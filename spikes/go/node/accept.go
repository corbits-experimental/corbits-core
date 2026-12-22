package node

import (
	"encoding/json"
	"strings"

	"intx/event"
	"intx/port"
	"intx/state"
	"intx/transition"
)

// AcceptInput says whether a caller may push an input to a run: one that
// has not ended, of a shape the format takes, that is not the node's own to
// push, and fits the gate it answers.
func AcceptInput(c *event.Codec, s *state.Run, raw json.RawMessage) (port.NewInput, *event.Failure) {
	if refused := runEnded(s); refused != nil {
		return port.NewInput{}, refused
	}
	in, err := port.ParseInput(c, raw)
	if err != nil {
		return port.NewInput{}, refuse("invalid-request", "input: %v", err)
	}
	if m := event.Classify(in.Kind).Module; m != "" && s.Status.DirectorHash != nil && !s.Declares(m) {
		return port.NewInput{}, refuse("unknown-module", "run %s declares no module %s", s.Status.RunID, m)
	}
	if what := nodeOwned(in); what != "" {
		return port.NewInput{}, refuse("invalid-request", "%s is the node's to push", what)
	}
	if err := transition.InputNames(in.Data); err != nil {
		return port.NewInput{}, refuse("invalid-request", "%v", err)
	}
	if d, ok := in.Data.(event.InputAnswerData); ok {
		if refused := fits(s, d); refused != nil {
			return port.NewInput{}, refused
		}
	}
	return in, nil
}

func runEnded(s *state.Run) *event.Failure {
	if !s.Ended() {
		return nil
	}
	return refuse("run-ended", "run %s has ended", s.Status.RunID)
}

func nodeOwned(in port.NewInput) string {
	switch d := in.Data.(type) {
	case event.InputTimerData:
		return "an input.timer"
	case event.InputChildEndedData:
		return "a child's end"
	case event.InputCancelData:
		if d.Origin == state.ParentTrigger {
			return "a parent's cancel"
		}
	case event.InputMessageData:
		if d.FromRun() != "" {
			return "a message with a fromRunId"
		}
	}
	if id := in.Data.ID(); strings.HasPrefix(id, event.NodeIDs) {
		return "input id " + id
	}
	return ""
}

func fits(s *state.Run, d event.InputAnswerData) *event.Failure {
	for _, gate := range s.Gates {
		switch {
		case gate.GateID != d.GateID:
			continue
		case gate.Type == "approval" && d.Answer.Decision == "":
			return refuse("invalid-request", `gate %s is an approval gate: answer it with a decision, "approved" or "denied"`, d.GateID)
		case gate.Type == "answer" && d.Answer.Content == nil:
			return refuse("invalid-request", "gate %s is an answer gate: answer it with content, the result it waits for", d.GateID)
		}
		return nil
	}
	return refuse("not-found", "no open gate %s on run %s", d.GateID, s.Status.RunID)
}

// AnswerInput is a gate's answer as the input that brings it.
func AnswerInput(c *event.Codec, s *state.Run, gateID, inputID string, answer json.RawMessage) (port.NewInput, *event.Failure) {
	err := c.CheckValue("GateAnswer", answer)
	switch {
	case err == nil:
	case !s.Ended() && s.GateOpen(gateID):
		return port.NewInput{}, refuse("invalid-request", "answer: %v", err)
	default:
		answer = json.RawMessage("{}")
	}
	raw, _ := json.Marshal(map[string]any{
		"kind": event.KindInputAnswer, "data": map[string]any{"inputId": inputID, "gateId": gateID, "answer": answer},
	})
	return AcceptInput(c, s, raw)
}

// CancelInput is an operator's cancel as the input that brings it.
func CancelInput(c *event.Codec, s *state.Run, inputID, reason, principal string) (port.NewInput, *event.Failure) {
	if reason == "" {
		return port.NewInput{}, refuse("invalid-request", "reason must be non-empty")
	}
	raw, _ := json.Marshal(map[string]any{
		"kind": event.KindInputCancel,
		"data": event.InputCancelData{InputID: inputID, Reason: reason, Origin: "operator", Principal: principal},
	})
	return AcceptInput(c, s, raw)
}
