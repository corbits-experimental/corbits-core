package state

import (
	"encoding/json"
	"slices"

	"intx/event"
)

// What a running run waits on.
const (
	OnAnswer  = "answer"
	OnInput   = "input"
	OnSignal  = "signal"
	OnChild   = "child"
	OnTimer   = "timer"
	OnMessage = "message"
)

// Report is what a caller is told of a run.
type Report struct {
	RunID     string          `json:"runId"`
	Status    string          `json:"status"`
	Output    json.RawMessage `json:"output,omitzero"`
	Error     *event.Failure  `json:"error,omitzero"`
	Reply     *string         `json:"reply,omitzero"`
	Gates     []OpenGate      `json:"gates"`
	WaitingOn string          `json:"waitingOn,omitzero"`
}

// onCaller are the waits only the caller, or someone they ask, can end.
var onCaller = []string{OnAnswer, OnInput, OnSignal, OnMessage}

// Settled says whether a run in a status, waiting on something or "", will
// do no more until its caller acts.
func Settled(status, waitingOn string) bool {
	return status != Running || slices.Contains(onCaller, waitingOn)
}

// Report tells of the run, the root of tree. Queued says its inbox holds an
// input it has yet to take.
func (s *Run) Report(tree []*Run, queued bool) Report {
	gates := OpenGates(tree)
	r := Report{RunID: s.Status.RunID, Status: s.Status.Status, Error: s.Status.Error, Gates: gates}
	if s.Status.Output != nil {
		r.Output = s.Status.Output.Shown()
	}
	if reply, ok := s.LastReply(); ok {
		r.Reply = &reply
	}
	r.WaitingOn = s.waitingOn(tree, len(gates) > 0, queued)
	return r
}

func (s *Run) waitingOn(tree []*Run, gated, queued bool) string {
	if s.Status.Status != Running || queued {
		return ""
	}
	if gated {
		return OnAnswer
	}
	children := s.childWaits(tree)
	if slices.ContainsFunc(children, func(on string) bool { return !slices.Contains(onCaller, on) }) {
		return OnChild
	}
	if slices.ContainsFunc(s.Signals.Awaited, func(a event.SignalAwaitedData) bool { return event.AwaitsInput(a.SignalName) }) {
		return OnInput
	}
	switch {
	case slices.ContainsFunc(s.Signals.Awaited, func(a event.SignalAwaitedData) bool { return a.SignalName == event.KindInputMessage }):
		return OnMessage
	case len(s.Signals.Awaited) > 0:
		return OnSignal
	case len(children) > 0:
		return children[0]
	case slices.ContainsFunc(s.Timers, func(t Timer) bool { return !t.Fired }):
		return OnTimer
	case len(s.InFlight) > 0 || s.Status.DirectorHash == nil:
		return ""
	}
	return OnMessage
}

// childWaits is what each child still running waits on, in spawn order: ""
// for one that is working, or that tree does not hold.
func (s *Run) childWaits(tree []*Run) []string {
	var waits []string
	for _, id := range s.ChildrenToLookUp() {
		on := ""
		for _, run := range tree {
			if run.Status.RunID == id {
				on = run.waitingOn(tree, false, false)
				break
			}
		}
		waits = append(waits, on)
	}
	return waits
}
