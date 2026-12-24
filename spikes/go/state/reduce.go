package state

import (
	"fmt"
	"slices"
	"time"

	"intx/event"
)

// Fold continues from, a state folded to some head (New when nil), with
// events, and leaves from unchanged.
func Fold(from *Run, events []event.Event) *Run {
	s := New()
	if from != nil {
		s = from.Clone()
	}
	for _, e := range events {
		s.Apply(e)
	}
	return s
}

// Apply folds one event into s in place. Apply is the reducer; Fold is the
// pure fold over it. Like every projection it is lenient: an event the
// transition rules would refuse changes what it can and is otherwise
// ignored, so any log can be read.
func (s *Run) Apply(e event.Event) {
	s.Head = e.Seq
	if s.Usage.Resting && fromOutside(e) {
		s.Usage.CycleTurns = 0
	}
	switch d := e.Data.(type) {
	case event.IntentData:
		s.IntentIDs[d.IntentID] = true
		s.InFlight = append(s.InFlight, e)
		s.applyIntent(e.Kind, d)
	case event.OutcomeData:
		s.applyOutcome(d)
	case event.InputRefusedData:
		// A refusal spends no input id (§3.6).
	case event.Input:
		s.InputIDs[d.ID()] = true
		s.applyInput(d)
	default:
		s.applyDecision(e)
	}
}

func (s *Run) applyDecision(e event.Event) {
	switch d := e.Data.(type) {
	case event.RunStartedData:
		s.start(e, d)
	case event.DirectorResolvedData:
		if had := s.Status.DirectorHash; had != nil && *had != d.DirectorHash {
			s.Status.PreviousHash = had
			s.replacedSeq = e.Seq
		}
		s.Status.DirectorHash = &d.DirectorHash
		s.Status.Modules = nil
		if len(d.Modules) > 0 {
			s.Status.Modules = d.Modules
		}
	case event.RunCompletedData:
		s.end(Completed, e.At)
		s.Status.Output = d.Output
	case event.RunFailedData:
		s.end(Failed, e.At)
		s.Status.Error = &d.Error
	case event.RunCancelledData:
		s.end(Cancelled, e.At)
	case event.TurnAppendedData:
		s.Conversation = append(s.Conversation, Entry{Seq: e.Seq, Turn: d.Turn})
		s.countTurn(d.Turn)
	case event.MessageSentData:
		s.Messages = append(s.Messages, d)
	case event.TurnCompactedData:
		s.compact(d)
	case event.UsageRecordedData:
		s.recordUsage(d)
	case event.TimerSetData:
		s.Timers = append(slices.DeleteFunc(s.Timers, func(t Timer) bool { return t.TimerID == d.TimerID }),
			Timer{TimerID: d.TimerID, At: d.At})
	case event.TimerClearedData:
		s.Timers = slices.DeleteFunc(s.Timers, func(t Timer) bool { return t.TimerID == d.TimerID })
	case event.GateOpenedData:
		s.Gates = append(s.Gates, Gate{GateOpenedData: d, OpenedAt: e.At})
		s.Status.OpenGates++
	case event.GateClearedData:
		if i := slices.IndexFunc(s.Gates, func(g Gate) bool { return g.GateID == d.GateID }); i >= 0 {
			s.Gates = slices.Delete(s.Gates, i, i+1)
		}
		s.Status.OpenGates--
	case event.SignalAwaitedData:
		s.Signals.await(d)
	case event.SignalAbandonedData:
		if i, ok := s.Signals.Await(d); ok {
			s.Signals.Awaited = slices.Delete(s.Signals.Awaited, i, i+1)
		}
	case event.ChildSpawnedData:
		s.Children[d.ChildRunID] = Child{
			ChildRunID: d.ChildRunID, DirectorRef: d.DirectorRef, DirectorHash: d.DirectorHash,
			Pool: d.Pool, ScheduleToStartMs: d.ScheduleToStartMs, StepID: d.StepID,
			Input: d.Input, SpawnedSeq: e.Seq,
		}
	case event.ChildCancelRequestedData:
		s.updateChild(d.ChildRunID, func(c *Child) {
			// A cancel is the last word: no input asked for after one counts.
			if !c.CancelRequested || d.Input == nil {
				c.CancelInput = d.Input
			}
			c.CancelRequested = true
		})
	case event.ValuesErasedData:
		// Only an erasure of every value marks the run erased (§3.7).
		if d.Values == nil {
			s.Status.Erased = e.At
		}
	default:
		s.applyStep(e.Data, e.Seq)
	}
}

// countTurn: an assistant turn that asks for no tool leaves the run resting.
func (s *Run) countTurn(turn event.Turn) {
	assistant := turn.Role == "assistant"
	if assistant {
		s.Usage.AssistantTurns++
		s.Usage.CycleTurns++
	}
	s.Usage.Resting = assistant && !slices.ContainsFunc(turn.Content, func(b event.Block) bool { return b.Type() == "tool_call" })
}

// fromOutside says whether an event brings something the run did not itself
// start: a message from outside its tree, a signal or a module's input.
func fromOutside(e event.Event) bool {
	switch d := e.Data.(type) {
	case event.InputMessageData:
		return d.FromRun() == ""
	case event.InputSignalData, event.ModuleInputData:
		return true
	}
	return false
}

func (s *Run) start(e event.Event, d event.RunStartedData) {
	s.Status = Status{
		Status: Running, RunID: e.RunID, StartedID: e.ID, DirectorRef: d.DirectorRef,
		StartHash: d.DirectorHash, Trigger: &d.Trigger, Principal: d.Principal,
		Labels: d.Labels, Pool: d.Pool, ScheduleToStartMs: d.ScheduleToStartMs,
		StartedAt: e.At,
	}
}

func (s *Run) end(status, at string) {
	s.Status.Status = status
	s.Status.EndedAt = at
}

// applyStep writes a step's view anew from each event of it, keeping the
// input its step.started gave (§6, steps).
func (s *Run) applyStep(data event.Data, seq int64) {
	switch d := data.(type) {
	case event.StepStartedData:
		s.putStep(Step{StepID: d.StepID, Phase: PhaseRunning, Attempt: d.Attempt, Input: &d.Input}, seq)
	case event.StepCompletedData:
		s.putStep(Step{StepID: d.StepID, Phase: PhaseCompleted, Attempt: d.Attempt, Output: &d.Output, InputID: d.InputID}, seq)
	case event.StepFailedData:
		phase := PhaseFailed
		if d.RoutedTo != "" {
			phase = PhaseRouted
		}
		s.putStep(Step{StepID: d.StepID, Phase: phase, Attempt: d.Attempt, Error: &d.Error, RoutedTo: d.RoutedTo}, seq)
	case event.StepAttemptScheduledData:
		s.putStep(Step{StepID: d.StepID, Phase: PhaseScheduled, Attempt: d.NextAttempt, TimerID: d.TimerID, Error: s.Steps[d.StepID].Error}, seq)
	case event.StepSkippedData:
		s.putStep(Step{StepID: d.StepID, Phase: PhaseSkipped, By: d.By}, seq)
	case event.CancelPropagatedData:
		if st, ok := s.Steps[d.StepID]; ok && !st.Settled() {
			s.putStep(Step{StepID: d.StepID, Phase: PhaseCancelled, Attempt: st.Attempt, By: d.By}, seq)
		}
	}
}

func (s *Run) putStep(st Step, seq int64) {
	if st.Settled() {
		st.SettledSeq = seq
	}
	if st.Input == nil {
		st.Input = s.Steps[st.StepID].Input
	}
	s.Steps[st.StepID] = st
}

func (s *Run) updateChild(id string, change func(*Child)) {
	if c, ok := s.Children[id]; ok {
		change(&c)
		s.Children[id] = c
	}
}

// compact puts the summary where the first entry at or after the range
// began, and drops the entries in the range.
func (s *Run) compact(d event.TurnCompactedData) {
	at := slices.IndexFunc(s.Conversation, func(entry Entry) bool { return entry.Seq >= d.FromSeq })
	if at < 0 {
		at = len(s.Conversation)
	}
	outside := func(entry Entry) bool { return entry.Seq < d.FromSeq || entry.Seq > d.ToSeq }
	conversation := make([]Entry, 0, len(s.Conversation)+len(d.Summary))
	for _, entry := range s.Conversation[:at] {
		if outside(entry) {
			conversation = append(conversation, entry)
		}
	}
	for _, turn := range d.Summary {
		conversation = append(conversation, Entry{Seq: d.ToSeq, Turn: turn})
	}
	for _, entry := range s.Conversation[at:] {
		if outside(entry) {
			conversation = append(conversation, entry)
		}
	}
	s.Conversation = conversation
}

func (s *Run) recordUsage(d event.UsageRecordedData) {
	s.Usage.Last = &d
	s.Usage.BySource = addUsage(s.Usage.BySource, event.SourceUsage{
		SourceID: d.Source.SourceID, Model: d.Source.Model, Usage: d.Usage,
	})
}

func (s *Run) applyInput(data event.Input) {
	switch d := data.(type) {
	case event.InputCancelData:
		if s.Status.Status == Running && s.Status.CancelRequested == nil {
			s.Status.CancelRequested = &CancelRequest{Reason: d.Reason, Origin: d.Origin, Principal: d.Principal}
		}
	case event.InputTimerData:
		s.fireTimer(d.TimerID)
	case event.InputSignalData:
		s.Signals.receive(d)
	case event.InputChildEndedData:
		s.updateChild(d.ChildRunID, func(c *Child) {
			c.Status, c.Output, c.Error, c.Usage = d.End.Status, d.End.Output, d.End.Error, d.End.Usage
		})
	}
}

// fireTimer marks the timer fired and makes each step scheduled on it
// pending, its next attempt free to start.
func (s *Run) fireTimer(timerID string) {
	if i := slices.IndexFunc(s.Timers, func(t Timer) bool { return t.TimerID == timerID && !t.Fired }); i >= 0 {
		s.Timers[i].Fired = true
	}
	for _, st := range s.Steps {
		if st.Phase == PhaseScheduled && st.TimerID == timerID {
			s.putStep(Step{StepID: st.StepID, Phase: PhasePending, Attempt: st.Attempt, Error: st.Error}, 0)
		}
	}
}

// Await finds the await an abandonment names: the same step, signal name
// and correlation id.
func (sg Signals) Await(d event.SignalAbandonedData) (int, bool) {
	i := slices.IndexFunc(sg.Awaited, func(a event.SignalAwaitedData) bool {
		return a.StepID == d.StepID && a.SignalName == d.SignalName && sameOptional(a.CorrelationID, d.CorrelationID)
	})
	return i, i >= 0
}

// pairs says whether an await and a signal meet: the same name and the
// same correlation id, absent equal to absent.
func pairs(a event.SignalAwaitedData, signalName string, correlationID *string) bool {
	return a.SignalName == signalName && sameOptional(a.CorrelationID, correlationID)
}

// await takes the earliest unmatched signal it pairs with, or waits.
func (sg *Signals) await(d event.SignalAwaitedData) {
	i := slices.IndexFunc(sg.Unmatched, func(u Unmatched) bool { return pairs(d, u.SignalName, u.CorrelationID) })
	if i < 0 {
		sg.Awaited = append(sg.Awaited, d)
		return
	}
	sg.Unmatched = slices.Delete(sg.Unmatched, i, i+1)
}

// receive takes the earliest await a new signal pairs with. A signal that
// pairs with none waits unmatched, unless an await under another name
// holds its correlation id: then it was misaddressed and is dropped.
func (sg *Signals) receive(d event.InputSignalData) {
	if sg.Observed[d.SignalID] {
		return
	}
	sg.Observed[d.SignalID] = true
	if i := slices.IndexFunc(sg.Awaited, func(a event.SignalAwaitedData) bool { return pairs(a, d.SignalName, d.CorrelationID) }); i >= 0 {
		sg.Awaited = slices.Delete(sg.Awaited, i, i+1)
		return
	}
	misaddressed := d.CorrelationID != nil && slices.ContainsFunc(sg.Awaited, func(a event.SignalAwaitedData) bool {
		return sameOptional(a.CorrelationID, d.CorrelationID)
	})
	if !misaddressed {
		sg.Unmatched = append(sg.Unmatched, Unmatched{
			SignalName: d.SignalName, SignalID: d.SignalID, Payload: d.Payload,
			CorrelationID: d.CorrelationID, Principal: d.Principal,
		})
	}
}

func sameOptional(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// With is the state after a decision its director means to append, for a
// director that reads what it has decided so far. The event stands in for
// the one the executor will write, whose id and time it cannot know.
func (s *Run) With(d event.Data) *Run {
	next, seq := s.Clone(), s.Head+1
	next.Apply(event.Event{
		V: event.Format, RunID: s.Status.RunID, Seq: seq, ID: fmt.Sprintf("draft-%d", seq), At: event.FormatTime(time.Unix(0, 0)),
		Actor: event.Actor{ExecutorID: "director", Lease: 1}, Kind: d.Kind(), Data: d,
	})
	return next
}
