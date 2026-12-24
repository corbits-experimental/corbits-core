// Package transition decides whether an event may follow a run's state
// . It reads only the log.
package transition

import (
	"encoding/json"
	"slices"
	"strings"

	"intx/event"
	"intx/port"
	"intx/state"
)

// Validate returns nil when e may be appended after s, and otherwise a
// *Refusal naming the first rule e breaks.
func Validate(s *state.Run, e event.Event) error {
	if e.Seq != s.Head+1 {
		return refuse(SeqFollowsHead, "seq %d does not follow head %d", e.Seq, s.Head)
	}
	if s.Head == 0 {
		if e.Kind != event.KindRunStarted {
			return refuse(RunStartedFirst, "%s before run.started", e.Kind)
		}
		return nil
	}
	k := event.Classify(e.Kind)
	for _, check := range []func(*state.Run, event.Event, event.KindOf) error{
		envelope, kind, ports, run, steps, timers, signalsAndGates, childrenAndTurns,
	} {
		if err := check(s, e, k); err != nil {
			return err
		}
	}
	return nil
}

// envelope checks what any event must be to follow the run's head.
func envelope(s *state.Run, e event.Event, k event.KindOf) error {
	switch {
	case e.Kind == event.KindRunStarted:
		return refuse(RunStartedOnce, "run.started after the run began")
	case e.RunID != s.Status.RunID:
		return refuse(SameRun, "event for run %s in run %s's log", e.RunID, s.Status.RunID)
	case s.Ended() && !recordsAfterEnd(s, e, k):
		return refuse(EndedRecordsOnly, "%s after run %s", e.Kind, s.Status.Status)
	}
	if err := unserved(s, e); err != nil {
		return err
	}
	switch {
	case s.Head == 1 && e.Kind != event.KindDirectorResolved && !endsUnserved(e):
		return refuse(ResolvedSecond, "%s before director.resolved", e.Kind)
	}
	if d, ok := e.Data.(event.DirectorResolvedData); ok {
		if d.DirectorRef != s.Status.DirectorRef {
			return refuse(ResolvedNamesDirector, "director.resolved names %s, and the run was started for %s", d.DirectorRef, s.Status.DirectorRef)
		}
		if current := s.Status.DirectorHash; current != nil && *current == d.DirectorHash {
			return refuse(ResolvedChangesHash, "director.resolved repeats the current hash %s", d.DirectorHash)
		}
	}
	// The node's values.erased is recorded, not decided, and takes no cause.
	if k.Class == event.ClassDecision && e.CausationID == "" && e.Kind != event.KindValuesErased {
		return refuse(DecisionCaused, "%s names no cause", e.Kind)
	}
	return nil
}

// recordsAfterEnd: past the terminal event the log takes only the outcomes
// of calls in flight, refusals, erasures and stops of live sidecars (§3.1).
func recordsAfterEnd(s *state.Run, e event.Event, k event.KindOf) bool {
	if k.Class == event.ClassOutcome || e.Kind == event.KindInputRefused || e.Kind == event.KindValuesErased {
		return true
	}
	if e.Kind != event.IntentKind("isolation", "stop") {
		return false
	}
	var ref port.SidecarRef
	return json.Unmarshal(e.Data.(event.IntentData).Input, &ref) == nil && slices.Contains(s.LiveSidecars(), ref.SidecarID)
}

func kind(s *state.Run, e event.Event, k event.KindOf) error {
	if !k.Known {
		return refuse(KnownKind, "%s is no kind of the protocol", e.Kind)
	}
	if k.Module != "" && !s.Declares(k.Module) && !answers(s, e) {
		return refuse(ModuleDeclared, "%s: the run's director declares no module %s", e.Kind, k.Module)
	}
	// Whether each value is a value position of its event is the node's to
	// judge, which reads that event.
	if d, ok := e.Data.(event.ValuesErasedData); ok {
		for _, ref := range d.Values {
			if ref.Seq > s.Head {
				return refuse(ErasedBefore, "values.erased names seq %d, past head %d", ref.Seq, s.Head)
			}
		}
	}
	return nil
}

// answers says whether an event is the outcome of a call in flight, which
// nothing else could end once the run's director declares its module no more.
func answers(s *state.Run, e event.Event) bool {
	d, ok := e.Data.(event.OutcomeData)
	if ok {
		_, ok = s.Intent(d.IntentID)
	}
	return ok
}

func ports(s *state.Run, e event.Event, k event.KindOf) error {
	switch d := e.Data.(type) {
	case event.IntentData:
		if s.IntentIDs[d.IntentID] {
			return refuse(IntentIDUnused, "intent %s is already in the log", d.IntentID)
		}
	case event.OutcomeData:
		intent, ok := s.Intent(d.IntentID)
		if !ok {
			return refuse(OutcomeInFlight, "no intent %s in flight", d.IntentID)
		}
		if strings.TrimPrefix(intent.Kind, "intent.") != strings.TrimPrefix(e.Kind, "outcome.") {
			return refuse(OutcomeSameOp, "%s answers %s", e.Kind, intent.Kind)
		}
		if e.CausationID != intent.ID {
			return refuse(OutcomeCausedByIntent, "%s must be caused by event %s", e.Kind, intent.ID)
		}
	case event.InputRefusedData:
		// A refusal records an input the run did not take; it spends no id.
	case event.Input:
		return input(s, d)
	}
	return nil
}

// newWork is what an input.cancel stops: nothing new starts once
// cancellation was asked for.
var newWork = map[string]bool{
	event.KindRunCompleted: true, event.KindRunFailed: true, event.KindStepStarted: true,
	event.KindStepSkipped: true, event.KindChildSpawned: true,
}

// run checks that cancel wins (§3.6): once asked for, the run may only end
// cancelled, and nothing new is started or asked of a port.
func run(s *state.Run, e event.Event, k event.KindOf) error {
	cancelled := s.Status.CancelRequested != nil
	stopsNewWork := newWork[e.Kind] || (k.Class == event.ClassIntent && !s.Ended())
	needsCancel := e.Kind == event.KindRunCancelled
	if d, ok := e.Data.(event.CancelPropagatedData); ok {
		// A racer stopped by the one that won goes while the run runs.
		stopsNewWork, needsCancel = d.By != "", d.By == ""
	}
	switch {
	case stopsNewWork && cancelled:
		return refuse(CancelStopsNewWork, "%s after cancellation was requested", e.Kind)
	case needsCancel && !cancelled:
		return refuse(CancelRequested, "%s without a cancellation request", e.Kind)
	}
	return nil
}

// unserved holds the node's two failures of a run no executor served to
// whether anything ran (§3.1): schedule-to-start-exceeded only on a log of
// run.started alone, unserved-after-start never there.
func unserved(s *state.Run, e event.Event) error {
	d, ok := e.Data.(event.RunFailedData)
	if !ok {
		return nil
	}
	atStart := s.Head == 1
	switch {
	case d.Error.Code == "schedule-to-start-exceeded" && !atStart:
		return refuse(UnservedCodes, "run.failed schedule-to-start-exceeded at seq %d: an executor appended after run.started, so the run fails unserved-after-start", e.Seq)
	case d.Error.Code == "unserved-after-start" && atStart:
		return refuse(UnservedCodes, "run.failed unserved-after-start at seq 2: nothing ran, so the run fails schedule-to-start-exceeded")
	}
	return nil
}

// endsUnserved is the node's end of a start no executor took in time,
// which comes before any director.resolved: its
// run.failed schedule-to-start-exceeded, or the input.cancel it records
// before the run.cancelled.
func endsUnserved(e event.Event) bool {
	if e.Kind == event.KindInputCancel {
		return true
	}
	d, ok := e.Data.(event.RunFailedData)
	return ok && d.Error.Code == "schedule-to-start-exceeded"
}
