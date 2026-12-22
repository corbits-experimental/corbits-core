package transition

import (
	"slices"
	"strings"

	"intx/event"
	"intx/state"
)

// steps checks what a run's decisions may do to its steps.
func steps(s *state.Run, e event.Event, _ event.KindOf) error {
	switch d := e.Data.(type) {
	case event.StepStartedData:
		return start(s, d)
	case event.StepCompletedData:
		return settle(s, e.Kind, d.StepID, d.Attempt, d.InputID)
	case event.StepFailedData:
		return settle(s, e.Kind, d.StepID, d.Attempt, "")
	case event.StepAttemptScheduledData:
		return retry(s, d)
	case event.StepSkippedData:
		return skip(s, d)
	case event.CancelPropagatedData:
		return stop(s, d)
	}
	return nil
}

// start: attempts are counted from the log, so a step's first start is
// its first attempt, and it starts again only as a retry, through its
// timer, at the attempt scheduled.
func start(s *state.Run, d event.StepStartedData) error {
	st, ok := s.Steps[d.StepID]
	switch {
	case !ok && d.Attempt != 1:
		return refuse(StartFirstAttempt, "step %s has not started: its first attempt is 1", d.StepID)
	case !ok:
		return nil
	case st.Phase != state.PhasePending:
		return refuse(StartFromPending, "step %s is %s", d.StepID, st.Phase)
	case d.Attempt != st.Attempt:
		return refuse(StartScheduledAttempt, "step %s is scheduled for attempt %d", d.StepID, st.Attempt)
	}
	return nil
}

func settle(s *state.Run, kind, stepID string, attempt int, inputID string) error {
	st, ok := s.Steps[stepID]
	switch {
	case !ok:
		return refuse(SettleKnownStep, "unknown step %s", stepID)
	case st.Phase != state.PhaseRunning:
		return refuse(SettleRunning, "%s for step in phase %s", kind, st.Phase)
	case attempt != st.Attempt:
		return refuse(SettleAttempt, "step %s is on attempt %d", stepID, st.Attempt)
	case inputID == "":
		return nil
	case !s.InputIDs[inputID]:
		return refuse(TakenInputHeld, "step %s took no input %s", stepID, inputID)
	}
	for _, other := range s.Steps {
		if other.InputID == inputID {
			return refuse(TakenInputFree, "input %s was taken by step %s", inputID, other.StepID)
		}
	}
	return nil
}

// retry: only a failure is retried; a completed, routed or cancelled step
// is never resurrected by a stray retry.
func retry(s *state.Run, d event.StepAttemptScheduledData) error {
	st, ok := s.Steps[d.StepID]
	switch {
	case !ok:
		return refuse(RetryKnownStep, "unknown step %s", d.StepID)
	case st.Settled() && st.Phase != state.PhaseFailed:
		return refuse(RetryUnsettledOrFailed, "cannot retry step %s from %s", d.StepID, st.Phase)
	case d.NextAttempt <= st.Attempt:
		return refuse(RetryLaterAttempt, "attempt %d does not follow %d", d.NextAttempt, st.Attempt)
	case !s.TimerHeld(d.TimerID):
		return refuse(RetryTimerSet, "timer %s is not set or has fired", d.TimerID)
	}
	return nil
}

// skip: only a step the log holds nothing of is skipped, and by a step
// that left it nothing to run on or won the race it was in.
func skip(s *state.Run, d event.StepSkippedData) error {
	if st, ok := s.Steps[d.StepID]; ok {
		return refuse(SkipUnseen, "cannot skip step %s: it is %s", d.StepID, st.Phase)
	}
	if d.By == "" {
		return nil
	}
	switch phase := s.Steps[d.By].Phase; phase {
	case state.PhaseSkipped, state.PhaseRouted, state.PhaseCompleted, state.PhaseFailed:
		return nil
	default:
		return refuse(SkipBySettled, "step %s is skipped by %s, which is %s", d.StepID, d.By, phaseOrAbsent(phase))
	}
}

// stop: a step stopped has not settled, and one stopped by another lost
// the race the other won.
func stop(s *state.Run, d event.CancelPropagatedData) error {
	if st, ok := s.Steps[d.StepID]; !ok || st.Settled() {
		return refuse(StopLiveStep, "cannot stop step %s: it is %s", d.StepID, phaseOrAbsent(st.Phase))
	}
	if d.By == "" {
		return nil
	}
	if phase := s.Steps[d.By].Phase; phase != state.PhaseCompleted && phase != state.PhaseFailed {
		return refuse(StopBySettled, "step %s is stopped by %s, which is %s", d.StepID, d.By, phaseOrAbsent(phase))
	}
	return nil
}

func phaseOrAbsent(phase string) string {
	if phase == "" {
		return "not in the log"
	}
	return phase
}

func timers(s *state.Run, e event.Event, _ event.KindOf) error {
	switch d := e.Data.(type) {
	case event.TimerSetData:
		// A timer's input id is fixed by its id, so a fired timer is spent.
		if s.InputIDs[event.TimerInputID(d.TimerID)] {
			return refuse(TimerSetUnspent, "timer %s has already fired", d.TimerID)
		}
	case event.TimerClearedData:
		if _, ok := s.Timer(d.TimerID); !ok {
			return refuse(TimerClearSet, "timer %s is not set", d.TimerID)
		}
	}
	return nil
}

func signalsAndGates(s *state.Run, e event.Event, _ event.KindOf) error {
	switch d := e.Data.(type) {
	case event.SignalAwaitedData:
		return stepKnown(s, d.StepID)
	case event.SignalAbandonedData:
		if err := stepKnown(s, d.StepID); err != nil {
			return err
		}
		// A delivery may have won the race, so no await is fine; an await
		// on the same step under another name or id is a mistarget.
		_, found := s.Signals.Await(d)
		stepAwaits := d.StepID != "" && slices.ContainsFunc(s.Signals.Awaited, func(a event.SignalAwaitedData) bool { return a.StepID == d.StepID })
		if !found && stepAwaits {
			return refuse(AbandonMatchesAwait, "signal.abandoned does not match step %s's await", d.StepID)
		}
	case event.GateOpenedData:
		if s.GateOpen(d.GateID) {
			return refuse(GateOpenedOnce, "gate %s is already open", d.GateID)
		}
	case event.GateClearedData:
		return gateOpen(s, d.GateID)
	case event.InputAnswerData:
		return gateOpen(s, d.GateID)
	}
	return nil
}

func stepKnown(s *state.Run, stepID string) error {
	if _, ok := s.Steps[stepID]; stepID != "" && !ok {
		return refuse(SignalStepKnown, "unknown step %s", stepID)
	}
	return nil
}

// gateOpen: an answer is taken only while its gate is open, so a late or
// early one never reaches a director.
func gateOpen(s *state.Run, gateID string) error {
	if !s.GateOpen(gateID) {
		return refuse(GateOpen, "gate %s is not open", gateID)
	}
	return nil
}

func childrenAndTurns(s *state.Run, e event.Event, _ event.KindOf) error {
	switch d := e.Data.(type) {
	case event.ChildSpawnedData:
		if _, ok := s.Children[d.ChildRunID]; ok {
			return refuse(ChildNew, "child %s already spawned", d.ChildRunID)
		}
	case event.MessageSentData:
		return message(s, d)
	case event.ChildCancelRequestedData:
		return childKnown(s, d.ChildRunID)
	case event.InputChildEndedData:
		if err := childKnown(s, d.ChildRunID); err != nil {
			return err
		}
		if s.Children[d.ChildRunID].Status != "" {
			return refuse(ChildEndsOnce, "child %s has ended", d.ChildRunID)
		}
	case event.TurnCompactedData:
		if d.FromSeq > d.ToSeq || d.ToSeq >= e.Seq {
			return refuse(CompactionBehind, "range [%d, %d] is not behind seq %d", d.FromSeq, d.ToSeq, e.Seq)
		}
	}
	return nil
}

// message: one goes to the parent that started the run or to a child it has
// not heard the end of, under an id free of its other messages and of the
// ids a node or a module's input would take in the receiver's inbox.
func message(s *state.Run, d event.MessageSentData) error {
	if d.To == event.ToParent {
		if _, ok := s.Parent(); !ok {
			return refuse(MessageReceiver, "message.sent to parent: no parent started this run")
		}
	} else if c, ok := s.Children[d.To]; !ok || c.Status != "" {
		return refuse(MessageReceiver, "message.sent to %s, which is not a live child of this run", d.To)
	}
	sent := slices.ContainsFunc(s.Messages, func(m event.MessageSentData) bool { return m.MessageID == d.MessageID })
	if sent || strings.HasPrefix(d.MessageID, event.NodeIDs) || strings.Contains(d.MessageID, ":") {
		return refuse(MessageIDFree, "message id %s is sent already, a node's or a module's", d.MessageID)
	}
	return nil
}

func childKnown(s *state.Run, childRunID string) error {
	if _, ok := s.Children[childRunID]; !ok {
		return refuse(ChildKnown, "unknown child %s", childRunID)
	}
	return nil
}
