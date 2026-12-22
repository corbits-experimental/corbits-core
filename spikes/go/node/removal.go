package node

import (
	"context"

	"intx/event"
	"intx/port"
)

// remove does what judge decides of a run, given what it needs read: its
// log under the lease, and what need adds.
func (n Node) remove(
	ctx context.Context, runID, principal string, need func(ctx context.Context, f *RemoveFacts) error, judge func(RemoveFacts) Verdict[Removed],
) (Removed, error) {
	if refused := checkRunID(runID); refused != nil {
		return refused, nil
	}
	decide := func(ctx context.Context, lease LeaseAnswer) (v Verdict[Removed], err error) {
		facts := RemoveFacts{RunID: runID, Lease: lease, Principal: principal, Over: n.over()}
		if lease.Held != 0 {
			if facts.Events, err = n.read(ctx, runID); err != nil {
				return v, err
			}
		}
		if need != nil {
			if err := need(ctx, &facts); err != nil {
				return v, err
			}
		}
		return judge(facts), nil
	}
	failed := func(f *event.Failure) Removed { return f }
	return task[Removed]{runID: runID, ttl: removeTTL, fence: true, judge: decide, failed: failed}.run(ctx, n)
}

// EraseRun erases everything an ended run said, its events kept.
func (n Node) EraseRun(ctx context.Context, runID, principal string) (Removed, error) {
	return n.remove(ctx, runID, principal, nil, EraseRun)
}

// DeleteRun deletes an ended run. Its id is never used again.
func (n Node) DeleteRun(ctx context.Context, runID string) (Removed, error) {
	head := func(ctx context.Context, f *RemoveFacts) (err error) {
		if f.Lease.Retired {
			f.Head, err = n.Stores.LogStore.Head(ctx, port.HeadRequest{RunID: runID})
		}
		return err
	}
	return n.remove(ctx, runID, "", head, DeleteRun)
}

func (n Node) queued(ctx context.Context, f *RemoveFacts) (err error) {
	f.Queued, err = n.Stores.Inbox.Pull(ctx, port.PullRequest{RunID: f.RunID, Max: QueuedRead})
	return err
}

// EraseValues erases the values refs name, by their position or their blob.
func (n Node) EraseValues(ctx context.Context, runID string, refs []event.ValueRef, principal string) (Removed, error) {
	if len(refs) == 0 {
		return refuse("invalid-request", "name at least one value to erase"), nil
	}
	need := func(ctx context.Context, f *RemoveFacts) error {
		if !needsQueue(*f, refs) {
			return nil
		}
		return n.queued(ctx, f)
	}
	return n.remove(ctx, runID, principal, need, func(f RemoveFacts) Verdict[Removed] { return EraseValues(f, refs) })
}

// EraseUnnamed deletes the blobs of a run that nothing of it names.
func (n Node) EraseUnnamed(ctx context.Context, runID string) (Removed, error) {
	need := func(ctx context.Context, f *RemoveFacts) error {
		if len(f.Events) == 0 {
			return nil
		}
		return n.queued(ctx, f)
	}
	return n.remove(ctx, runID, "", need, EraseUnnamed)
}
