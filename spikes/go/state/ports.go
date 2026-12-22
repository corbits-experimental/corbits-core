package state

import (
	"encoding/json"
	"slices"

	"intx/event"
	"intx/port"
)

// The isolation view reads these few fields of the isolation ops' inputs
// and outputs.
type (
	sidecarRef struct {
		SidecarID string `json:"sidecarId"`
		Name      string `json:"name"` // isolation.deliver's
	}
	sidecarStarted struct {
		SidecarID string `json:"sidecarId"`
		PublicKey string `json:"publicKey"`
	}
	delivered struct {
		EnvelopeHash string `json:"envelopeHash"`
	}
)

// A deliver or call failing so finds its sidecar gone.
var sidecarGone = map[string]bool{"sidecar-lost": true, "not-found": true}

func (s *Run) applyIntent(kind string, d event.IntentData) {
	if kind != event.IntentKind("isolation", "stop") {
		return
	}
	var ref sidecarRef
	if json.Unmarshal(d.Input, &ref) != nil {
		return
	}
	s.updateSidecar(ref.SidecarID, func(sc *Sidecar) {
		if sc.Status == SidecarLive {
			sc.Status = SidecarStopped
		}
	})
}

func (s *Run) applyOutcome(d event.OutcomeData) {
	i := slices.IndexFunc(s.InFlight, func(e event.Event) bool { return e.Data.(event.IntentData).IntentID == d.IntentID })
	if i < 0 {
		return
	}
	intent := s.InFlight[i]
	s.InFlight = slices.Delete(s.InFlight, i, i+1)
	k := event.Classify(intent.Kind)
	if k.Module != "" {
		return
	}
	result := d.Result
	switch k.Port + "." + k.Op {
	case "inference.complete":
		if result.OK {
			if s.Usage.Inferences == 0 {
				s.Usage.CycleTurns = 0
			}
			s.Usage.Inferences++
			s.Usage.Attempts = 0
		} else {
			s.Usage.Attempts++
		}
	case "tools.list":
		var out port.ToolsListOutput
		if result.OK && json.Unmarshal(result.Output, &out) == nil {
			s.Tools = out.Tools
		}
	case "isolation.start":
		var out sidecarStarted
		if result.OK && json.Unmarshal(result.Output, &out) == nil {
			s.Isolation = append(s.Isolation, Sidecar{
				SidecarID: out.SidecarID, PublicKey: out.PublicKey,
				Delivered: map[string]string{}, Status: SidecarLive,
			})
		}
	case "isolation.deliver", "isolation.call":
		s.answerSidecar(intent.Data.(event.IntentData).Input, result)
	}
}

// answerSidecar marks a live sidecar lost when a call to it found it gone,
// and records the envelope an ok delivery put there under its name.
func (s *Run) answerSidecar(input json.RawMessage, result event.PortResult) {
	var ref sidecarRef
	if json.Unmarshal(input, &ref) != nil {
		return
	}
	s.updateSidecar(ref.SidecarID, func(sc *Sidecar) {
		if !result.OK {
			if sc.Status == SidecarLive && sidecarGone[result.Error.Code] {
				sc.Status = SidecarLost
			}
			return
		}
		var out delivered
		if ref.Name != "" && json.Unmarshal(result.Output, &out) == nil && out.EnvelopeHash != "" {
			sc.Delivered[ref.Name] = out.EnvelopeHash
		}
	})
}

func (s *Run) updateSidecar(id string, change func(*Sidecar)) {
	if i := slices.IndexFunc(s.Isolation, func(sc Sidecar) bool { return sc.SidecarID == id }); i >= 0 {
		change(&s.Isolation[i])
	}
}
