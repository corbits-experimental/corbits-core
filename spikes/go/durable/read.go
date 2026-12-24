package durable

import (
	"errors"
	"fmt"
	"slices"

	"intx/event"
	"intx/module"
	"intx/state"
)

// Phase is where the run of a durable function stands.
type Phase string

const (
	PhaseRunning Phase = "running"
	// PhaseParked is a run whose function no longer fits its log.
	PhaseParked Phase = "parked"
	// PhaseUndoing is a run whose function is over and is being undone.
	PhaseUndoing Phase = "undoing"
	PhaseEnded   Phase = "ended"
)

// Reading is what the log alone says of a durable function's run. Its lists
// are step ids.
type Reading struct {
	Phase Phase `json:"phase"`
	// Problem is why a parked run is.
	Problem *Problem `json:"problem,omitzero"`
	// Error is what ended the function, once something did.
	Error *event.Failure `json:"error,omitzero"`
	// Waiting are the steps a run that has not ended waits for.
	Waiting []string `json:"waiting"`
	// Owed are the steps that may have had an effect nothing took back, the
	// last begun first. No engine undoes them once the run has ended: what is
	// left is for a person.
	Owed []string `json:"owed"`
	// Unanswered are the steps that settled while a call or a child of
	// theirs goes on, which may still have its effect.
	Unanswered []string `json:"unanswered"`
	// Unread are the steps whose records are absent or cannot be read, and of
	// which the other lists but Doubted say nothing.
	Unread []string `json:"unread"`
	// Doubted are the steps ever in doubt, whatever became of them.
	Doubted []string `json:"doubted"`
}

// ErrUnread is what Read says of a log that lacks one of the durable events
// themselves, erased say, or what is read from one: nothing sure can be told
// from the rest.
var ErrUnread = errors.New("an event of the module " + Name + " is absent or cannot be read")

// Read says where a run stands, without its function. It refuses, with an
// event.Failure, a run that is no durable function's (no-durable-module) and
// one written in a version of the format this package does not read
// (module-version), and answers ErrUnread for a log with a hole in it.
func Read(log []event.Event) (Reading, error) {
	// The module's input is none of its events: the step that took a stop holds
	// what it said, so one that was erased takes nothing from the answer.
	told := slices.DeleteFunc(slices.Clone(log), func(e event.Event) bool { return e.Kind == stopKind })
	s := module.Fold([]*module.Module{Module}, nil, told)
	if !s.Declares(Name) {
		return Reading{}, event.Failure{Code: "no-durable-module", Message: "the run's director declares no module " + Name}
	}
	if unread := s.Slots[Name].Unread; unread != 0 {
		return Reading{}, event.Failure{Code: "module-version", Message: fmt.Sprintf(
			"the run was written under %s@%d, and this reads version %d", Name, unread, Version)}
	}
	l := s.Of(Module).(ledger)
	if s.Slots[Name].Absent || l.unread {
		return Reading{}, ErrUnread
	}
	steps := stepsOf(s.Run)
	r := Reading{Phase: PhaseRunning, Error: l.Ended, Waiting: []string{}, Owed: []string{}, Unanswered: []string{},
		Unread: steps.unreadIn(log), Doubted: append([]string{}, l.Doubted...)}
	switch {
	case s.Status.Status != state.Running:
		r.Phase = PhaseEnded
	case l.Ended != nil:
		r.Phase = PhaseUndoing
	case l.Parks > 0 && s.GateOpen(changedGate(l.Parks)):
		r.Phase, r.Problem = PhaseParked, &l.Parked.Problem
	}
	for _, b := range steps.inOrder() {
		if b.open() && r.Phase != PhaseEnded {
			r.Waiting = append(r.Waiting, b.StepID)
		}
		if b.Settled() && steps.inFlight(b) {
			r.Unanswered = append(r.Unanswered, b.StepID)
		}
	}
	after := steps.gaveAfterUndo(log)
	for _, b := range slices.Backward(steps.own) {
		undo := steps.undoOf(b.StepID)
		isUndone := undo != nil && undo.Phase == state.PhaseCompleted
		// A function that returned accepted what it was handed, but for a step
		// whose undo it asked for and did not get.
		completed := s.Status.Status != state.Completed || undo != nil
		if after[b.StepID] || !isUndone && l.owed(b, completed, r.Phase == PhaseEnded) {
			r.Owed = append(r.Owed, b.StepID)
		}
	}
	return r, nil
}

// unreadIn lists the steps that cannot be read in the order a log began them.
func (s *steps) unreadIn(log []event.Event) []string {
	ids, seen := []string{}, map[string]bool{}
	for _, e := range log {
		d, ok := e.Data.(event.StepStartedData)
		if ok && !seen[d.StepID] && s.byID[d.StepID].unread {
			ids = append(ids, d.StepID)
			seen[d.StepID] = true
		}
	}
	return ids
}

// gaveAfterUndo are the steps a call or a child of which gave an output once
// their undo had begun: nobody can say which of the two came first.
func (s *steps) gaveAfterUndo(log []event.Event) map[string]bool {
	stepOf, started, after := map[string]string{}, map[string]bool{}, map[string]bool{}
	for _, b := range s.own {
		if s.undoOf(b.StepID) == nil {
			continue
		}
		for k := 1; k <= b.Attempt; k++ {
			stepOf[callID(b.StepID, k)] = b.StepID
			stepOf[childRunID(s.run.Status.RunID, b.StepID, k)] = b.StepID
		}
	}
	gave := func(id string) {
		if step, ok := stepOf[id]; ok && started[undoID(step)] {
			after[step] = true
		}
	}
	for _, e := range log {
		switch d := e.Data.(type) {
		case event.StepStartedData:
			started[d.StepID] = true
		case event.OutcomeData:
			if _, failure := read(d); failure == nil {
				gave(d.IntentID)
			}
		case event.InputChildEndedData:
			if d.End.Status == state.Completed {
				gave(d.ChildRunID)
			}
		}
	}
	return after
}
