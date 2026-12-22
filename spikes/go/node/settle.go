package node

import (
	"context"
	"slices"

	"intx/event"
	"intx/port"
	"intx/state"
)

// Look is what a node made of a run it looked at: ended, or when to look
// again, if ever.
type Look struct {
	Ended   bool   `json:"ended"`
	DueInMs *int64 `json:"dueInMs,omitzero"`
}

// maxPull is the most inputs a node reads to settle a run.
const maxPull = 1000

func lookOf(s *state.Run, seen Seen) (look Look, due bool) {
	ms, ok := dueIn(s, seen)
	if ok {
		look.DueInMs = &ms
	}
	return look, ok && ms <= 0
}

// Settle ends a run no executor has served in the time it is given. What a
// first look finds overdue is judged again under the run's lease.
func (n Node) Settle(ctx context.Context, s *state.Run) (Look, error) {
	runID := s.Status.RunID
	if runID == "" {
		return Look{}, nil
	}
	seen, abandoned, err := n.seen(ctx, s)
	if err != nil {
		return Look{}, err
	}
	look, due := lookOf(s, seen)
	if !due {
		return look, nil
	}
	acquired, err := n.Stores.Lease.Acquire(ctx, port.AcquireRequest{RunID: runID, ExecutorID: n.ExecutorID, TTLMs: n.ttl().Milliseconds()})
	if err != nil || !acquired.OK {
		return Look{}, err
	}
	unfinished := true
	defer func() {
		_, _ = n.Stores.Lease.Release(context.WithoutCancel(ctx), port.ReleaseRequest{RunID: runID, Lease: acquired.Lease, Unfinished: unfinished})
	}()
	look, unfinished, err = n.settleUnder(ctx, runID, acquired.Lease, abandoned)
	return look, err
}

// seen is what the stores say of a run's wait, before its lease is taken.
func (n Node) seen(ctx context.Context, s *state.Run) (Seen, *port.Abandoned, error) {
	runID, seen := s.Status.RunID, Seen{}
	listed, err := n.Stores.Lease.Abandoned(ctx, port.AbandonedRequest{Limit: 1, RunID: runID})
	if err != nil {
		return seen, nil, err
	}
	var abandoned *port.Abandoned
	if len(listed) > 0 {
		abandoned = &listed[0]
		seen.Abandoned = &Waited{abandoned.WaitedMs}
	}
	if err := n.waiting(ctx, runID, &seen); err != nil {
		return seen, nil, err
	}
	if s.Status.ScheduleToStartMs == 0 && seen.Waiting != nil {
		// Only a cancel bounds this run's wait.
		seen.Inputs, err = n.Stores.Inbox.Pull(ctx, port.PullRequest{RunID: runID, Max: maxPull})
	}
	return seen, abandoned, err
}

func (n Node) waiting(ctx context.Context, runID string, seen *Seen) error {
	waiting, err := n.Stores.Inbox.Waiting(ctx, port.WaitingRequest{Limit: 1, RunID: runID})
	if len(waiting) > 0 {
		seen.Waiting = &Waited{waiting[0].WaitedMs}
	}
	return err
}

// settleUnder judges a run under its lease and ends it if it is still
// overdue. unfinished says to leave the run for an executor to find.
func (n Node) settleUnder(ctx context.Context, runID string, lease int64, abandoned *port.Abandoned) (look Look, unfinished bool, err error) {
	s, err := n.State(ctx, runID)
	if err != nil {
		return Look{}, true, err
	}
	seen, err := n.seenUnder(ctx, s)
	if err != nil {
		return Look{}, true, err
	}
	if abandoned != nil && lease == abandoned.Lease+1 {
		// Nobody has held the run since it was found abandoned.
		seen.Abandoned = &Waited{abandoned.WaitedMs}
	}
	settled := SettleUnserved(s, seen)
	if len(settled.Append) == 0 {
		look, _ := lookOf(s, seen)
		working := !s.Ended() && (s.Head == 1 || len(s.InFlight) > 0 || len(pending(s, seen.Inputs)) > 0)
		return look, working, nil
	}
	result, err := n.Stores.LogStore.Append(ctx, port.AppendRequest{
		RunID: runID, ExpectedSeq: &s.Head, Lease: lease, Events: n.settling(s, lease, settled.Append),
	})
	if err != nil || !result.OK {
		return Look{}, true, err
	}
	if err := n.Stores.Inbox.Ack(ctx, port.AckRequest{RunID: runID, InputIDs: settled.Ack}); err != nil {
		return Look{}, true, err
	}
	if err := n.unputRefused(ctx, runID, settled.refusedSpills(seen.Inputs)); err != nil {
		return Look{}, true, err
	}
	return Look{Ended: true}, false, nil
}

// seenUnder reads the run's inbox again, acking what would leave no event.
func (n Node) seenUnder(ctx context.Context, s *state.Run) (seen Seen, err error) {
	runID := s.Status.RunID
	if seen.Inputs, err = n.Stores.Inbox.Pull(ctx, port.PullRequest{RunID: runID, Max: maxPull}); err != nil {
		return seen, err
	}
	var stale []string
	for _, in := range seen.Inputs {
		if unrecorded(s, in) {
			stale = append(stale, in.Data.ID())
		}
	}
	if len(stale) > 0 {
		if err := n.Stores.Inbox.Ack(ctx, port.AckRequest{RunID: runID, InputIDs: stale}); err != nil {
			return seen, err
		}
	}
	return seen, n.waiting(ctx, runID, &seen)
}

// settling stamps what ends a run: its end is caused by the cancel it
// records, or by its start.
func (n Node) settling(s *state.Run, lease int64, drafts []Draft) []event.Event {
	events, cause := n.stamped(s.Status.RunID, lease, drafts), s.Status.StartedID
	for i := range events {
		switch e := &events[i]; {
		case event.Terminal(e.Kind):
			e.CausationID = cause
		case e.Kind == event.KindInputCancel:
			cause = e.ID
		}
	}
	return events
}

// unputRefused deletes blobs refused inputs were spilled to, except any an
// event of the run names.
func (n Node) unputRefused(ctx context.Context, runID string, spilled []string) error {
	if n.Stores.Blobs == nil || len(spilled) == 0 {
		return nil
	}
	events, err := n.read(ctx, runID)
	if err != nil {
		return err
	}
	ids := slices.DeleteFunc(spilled, func(blob string) bool {
		return slices.ContainsFunc(events, func(e event.Event) bool {
			return slices.ContainsFunc(e.Blobs, func(b event.BlobEntry) bool { return b.Blob == blob })
		})
	})
	if len(ids) == 0 {
		return nil
	}
	return n.Stores.Blobs.Delete(ctx, port.DeleteBlobsRequest{RunID: runID, IDs: &ids})
}
