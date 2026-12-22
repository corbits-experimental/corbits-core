package node

import (
	"context"
	"time"

	"intx/event"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// ServeDuties does what a node owes for a run, and for each run it starts
// in doing so, and answers what was owed. Every duty is safe to do again.
// now is for an inbox that keeps no time of its own: only what is due by it
// is pushed.
func (n Node) ServeDuties(ctx context.Context, run *state.Run, now *time.Time) (Duties, error) {
	ids := run.ChildrenToLookUp()
	if link, ok := run.Parent(); ok {
		ids = append(ids, link.ParentRunID)
	}
	runs := map[string]*state.Run{}
	for _, id := range ids {
		s, err := n.State(ctx, id)
		if err != nil {
			return Duties{}, err
		}
		runs[id] = s
	}
	owed, err := DutiesOf(run, func(id string) *state.Run { return runs[id] })
	if err != nil {
		return owed, err
	}
	for _, duty := range owed.Start {
		if _, err := n.Start(ctx, duty.RunID, duty.Duty); err != nil {
			return owed, err
		}
		s, err := n.State(ctx, duty.RunID)
		if err == nil {
			_, err = n.ServeDuties(ctx, s, now)
		}
		if err != nil {
			return owed, err
		}
	}
	for _, duty := range PlanPushes(owed.Push, now).Push {
		if err := n.push(ctx, duty); err != nil {
			return owed, err
		}
	}
	for _, duty := range owed.Ack {
		if err := n.Stores.Inbox.Ack(ctx, port.AckRequest{RunID: duty.RunID, InputIDs: []string{duty.InputID}}); err != nil {
			return owed, err
		}
	}
	return owed, nil
}

// push queues an input for a run, with its own copy of the bytes it names.
// A run closed since has nothing to be brought.
func (n Node) push(ctx context.Context, duty Push) error {
	in := duty.Input
	if from := sender(in); from != "" {
		handed, err := payload.HandOff(ctx, n.Stores.Blobs, from, duty.RunID, payload.OfInput(in))
		if isClosed(err) {
			return nil
		}
		if err == nil {
			in, err = inputOf(handed)
		}
		if err != nil {
			return err
		}
	}
	if duty.Replaces {
		if err := n.Stores.Inbox.Ack(ctx, port.AckRequest{RunID: duty.RunID, InputIDs: []string{in.Data.ID()}}); err != nil {
			return err
		}
	}
	_, err := n.Stores.Inbox.Push(ctx, port.PushRequest{RunID: duty.RunID, Input: in, NotBefore: duty.NotBefore})
	return err
}

// sender is the run whose blobs hold the bytes an input names, if another.
func sender(in port.NewInput) string {
	switch d := in.Data.(type) {
	case event.InputChildEndedData:
		return d.ChildRunID
	case event.InputMessageData:
		return d.FromRun()
	}
	return ""
}
