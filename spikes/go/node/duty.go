package node

import (
	"encoding/json"
	"fmt"
	"time"

	"intx/event"
	"intx/port"
	"intx/state"
)

// Push is an input a node owes a run, not before a time for a timer's.
// Replaces says to take back the one queued under its id first.
type Push struct {
	RunID     string        `json:"runId"`
	Input     port.NewInput `json:"input"`
	NotBefore string        `json:"notBefore,omitzero"`
	Replaces  bool          `json:"replaces,omitzero"`
}

// Ack is an input a node takes back from a run's inbox.
type Ack struct {
	RunID   string `json:"runId"`
	InputID string `json:"inputId"`
}

// StartDuty is a run a node owes a start.
type StartDuty struct {
	RunID string `json:"runId"`
	Duty
}

// Duties are what a node owes for a run: its children started, inputs
// pushed and a dead run's timers taken back.
type Duties struct {
	Start []StartDuty `json:"start"`
	Push  []Push      `json:"push"`
	Ack   []Ack       `json:"ack"`
}

// TimerInput is the input a timer fires as.
func TimerInput(timerID string) port.NewInput {
	d := event.InputTimerData{InputID: event.TimerInputID(timerID), TimerID: timerID}
	return port.NewInput{Kind: d.Kind(), Data: d}
}

// ChildEnded is the input that tells a parent its child ended.
func ChildEnded(childRunID string, end event.ChildEnd) port.NewInput {
	id := event.NodeIDs + "child-" + event.Hash64(childRunID)
	d := event.InputChildEndedData{InputID: id, ChildRunID: childRunID, End: end}
	return port.NewInput{Kind: d.Kind(), Data: d}
}

// ChildCancel is the cancel a parent's cancel, or its end, sends a child.
func ChildCancel(parentRunID string) port.NewInput {
	d := event.InputCancelData{
		InputID: event.NodeIDs + "cancel", Reason: fmt.Sprintf("parent %s cancelled", parentRunID), Origin: state.ParentTrigger,
	}
	return port.NewInput{Kind: d.Kind(), Data: d}
}

// childStop is what a child asked to stop, or outliving its parent, is sent:
// the input its parent asked for while the parent lives and the child
// declares that input's module, else a cancel.
func childStop(parent *state.Run, child state.Child, s *state.Run) port.NewInput {
	if in := child.CancelInput; in != nil && !parent.Ended() {
		if name := event.Classify(in.Kind).Module; s.Declares(name) {
			return port.NewInput{Kind: in.Kind, Data: event.NewModuleInput(in.Kind, name+":"+event.NodeIDs+"cancel", in.Data)}
		}
	}
	return ChildCancel(parent.Status.RunID)
}

// DutiesOf works out what a node owes for run. lookup answers another run's
// state, nil for one it does not know. A child's log that another run or
// director started is an error: its id was taken.
func DutiesOf(run *state.Run, lookup func(runID string) *state.Run) (Duties, error) {
	owed := Duties{Start: []StartDuty{}, Push: []Push{}, Ack: []Ack{}}
	runID := run.Status.RunID
	if runID == "" {
		return owed, nil
	}
	for _, id := range run.ChildrenToLookUp() {
		if err := owed.child(run, run.Children[id], lookup(id)); err != nil {
			return owed, err
		}
	}
	if link, ok := run.Parent(); ok {
		if parent := lookup(link.ParentRunID); parent != nil {
			if child, ok := parent.Children[runID]; ok {
				if err := owed.child(parent, child, run); err != nil {
					return owed, err
				}
			}
		}
	}
	for _, t := range run.Timers {
		switch fires := TimerInput(t.TimerID); {
		case t.Fired:
		case run.Ended():
			owed.Ack = append(owed.Ack, Ack{runID, fires.Data.ID()})
		default:
			owed.Push = append(owed.Push, Push{RunID: runID, Input: fires, NotBefore: t.At, Replaces: true})
		}
	}
	return owed, nil
}

// child adds what is owed between a parent and one of its children, whose
// state is nil while it has no log.
func (o *Duties) child(parent *state.Run, child state.Child, s *state.Run) error {
	parentID := parent.Status.RunID
	if s == nil || s.Head == 0 {
		if !parent.Ended() {
			o.Start = append(o.Start, childStart(parent, child))
		}
		return nil
	}
	link, spawned := s.Parent()
	if !spawned || link.StepID != child.StepID || s.Status.DirectorRef != child.DirectorRef {
		return fmt.Errorf("child run %s of %s exists under another parent or director", child.ChildRunID, parentID)
	}
	if link.ParentRunID != parentID {
		// The child of the run this one was forked from.
		return nil
	}
	if !parent.Ended() {
		o.messages(s, event.ToParent, parent)
		if !s.Ended() {
			o.messages(parent, child.ChildRunID, s)
		}
	}
	if s.Ended() {
		if end := ChildEnded(child.ChildRunID, endOf(s)); !parent.Ended() && !parent.InputIDs[end.Data.ID()] {
			o.Push = append(o.Push, Push{RunID: parentID, Input: end})
		}
		return nil
	}
	if stop := childStop(parent, child, s); (child.CancelRequested || parent.Ended()) && !s.InputIDs[stop.Data.ID()] {
		o.Push = append(o.Push, Push{RunID: child.ChildRunID, Input: stop})
	}
	return nil
}

// messages owes a receiver each message a sender sent it and it has not
// recorded, named as coming from the sender's run.
func (o *Duties) messages(from *state.Run, to string, receiver *state.Run) {
	for _, sent := range from.Messages {
		if sent.To != to || receiver.InputIDs[sent.MessageID] {
			continue
		}
		message := map[string]json.RawMessage{}
		_ = json.Unmarshal(sent.Message, &message)
		message["fromRunId"], _ = json.Marshal(from.Status.RunID)
		raw, _ := json.Marshal(message)
		d := event.InputMessageData{InputID: sent.MessageID, Message: raw, Principal: from.Status.Principal}
		o.Push = append(o.Push, Push{RunID: receiver.Status.RunID, Input: port.NewInput{Kind: d.Kind(), Data: d}})
	}
}

func childStart(parent *state.Run, child state.Child) StartDuty {
	payload, _ := json.Marshal(state.ParentLink{ParentRunID: parent.Status.RunID, StepID: child.StepID, Input: child.Input})
	return StartDuty{child.ChildRunID, Duty{
		DirectorRef: child.DirectorRef, DirectorHash: child.DirectorHash, Pool: child.Pool, ScheduleToStartMs: child.ScheduleToStartMs,
		Trigger:   event.Trigger{Type: state.ParentTrigger, Payload: payload},
		Principal: parent.Status.Principal, Labels: parent.Status.Labels,
	}}
}

func endOf(s *state.Run) event.ChildEnd {
	end := event.ChildEnd{Status: s.Status.Status, Output: s.Status.Output, Error: s.Status.Error}
	if usage := s.TreeUsage(); len(usage) > 0 {
		end.Usage = usage
	}
	return end
}

// Plan is which pushes to make now, and when the next one falls due.
type Plan struct {
	Push   []Push `json:"push"`
	NextAt string `json:"nextAt,omitzero"`
}

// PlanPushes makes every push now, each with its time for the inbox to
// keep, or given now, for an inbox that keeps none, only those due by it.
func PlanPushes(owed []Push, now *time.Time) Plan {
	if now == nil {
		return Plan{Push: owed}
	}
	plan, next := Plan{Push: []Push{}}, time.Time{}
	for _, duty := range owed {
		at, err := event.ParseTime(duty.NotBefore)
		switch {
		case duty.NotBefore == "" || (err == nil && !at.After(*now)):
			duty.NotBefore = ""
			plan.Push = append(plan.Push, duty)
		case plan.NextAt == "" || at.Before(next):
			plan.NextAt, next = duty.NotBefore, at
		}
	}
	return plan
}
