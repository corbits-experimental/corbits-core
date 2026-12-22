package node

import (
	"context"
	"time"

	"intx/event"
	"intx/port"
)

// task is one thing a node does to a run under its lease. judge reads what
// it needs and decides; failed answers a store call that was refused.
type task[A any] struct {
	runID string
	ttl   time.Duration
	// fence keeps an older lease's holder from appending before the read.
	fence  bool
	judge  func(ctx context.Context, lease LeaseAnswer) (Verdict[A], error)
	failed func(*event.Failure) A
}

// run takes the lease, does what the task decides and lets the lease go.
// A release that fails changes nothing: the lease runs out.
func (t task[A]) run(ctx context.Context, n Node) (answer A, err error) {
	acquired, err := n.Stores.Lease.Acquire(ctx, port.AcquireRequest{RunID: t.runID, ExecutorID: n.ExecutorID, TTLMs: t.ttl.Milliseconds()})
	if err != nil {
		return answer, err
	}
	if !acquired.OK {
		v, err := t.judge(ctx, LeaseAnswer{Retired: acquired.Retired, Busy: !acquired.Retired})
		if err != nil {
			return answer, err
		}
		return t.do(ctx, n, 0, v, new(bool))
	}
	unfinished := false
	defer func() {
		_, _ = n.Stores.Lease.Release(context.WithoutCancel(ctx), port.ReleaseRequest{RunID: t.runID, Lease: acquired.Lease, Unfinished: unfinished})
	}()
	lease := LeaseAnswer{Held: acquired.Lease}
	if t.fence {
		ok, err := n.fence(ctx, t.runID, acquired.Lease)
		if err != nil {
			return answer, err
		}
		if !ok {
			lease = LeaseAnswer{Busy: true}
		}
	}
	v, err := t.judge(ctx, lease)
	if err != nil {
		return answer, err
	}
	return t.do(ctx, n, lease.Held, v, &unfinished)
}

// fence makes the log refuse every lease before this one, unless the run
// has no log.
func (n Node) fence(ctx context.Context, runID string, lease int64) (bool, error) {
	head, err := n.Stores.LogStore.Head(ctx, port.HeadRequest{RunID: runID})
	if err != nil || head == 0 {
		return true, err
	}
	fenced, err := n.Stores.LogStore.Append(ctx, port.AppendRequest{RunID: runID, Lease: lease, Events: []event.Event{}})
	return fenced.OK, err
}

// do carries a verdict out, its calls in order, and says whether the lease
// is to be released unfinished.
func (t task[A]) do(ctx context.Context, n Node, lease int64, v Verdict[A], unfinished *bool) (answer A, err error) {
	*unfinished = v.Release == Unfinished
	if failure, err := n.reconcile(ctx, t.runID, lease, v.Before); err != nil || failure != nil {
		return t.or(failure, answer), err
	}
	if v.Append != nil {
		result, err := n.Stores.LogStore.Append(ctx, port.AppendRequest{
			RunID: t.runID, ExpectedSeq: &v.Append.ExpectedSeq, Lease: lease, Events: n.stamped(t.runID, lease, v.Append.Events),
		})
		if err != nil {
			return answer, err
		}
		found := result.Error == port.SequenceConflict
		if v.Release == UnfinishedIfLogged {
			*unfinished = result.OK || found
		}
		switch {
		case found:
			return v.Append.Conflict, nil
		case !result.OK:
			return v.Append.Refused, nil
		}
	}
	failure, err := n.reconcile(ctx, t.runID, lease, v.Reconcile)
	return t.or(failure, v.Answer), err
}

func (t task[A]) or(failure *event.Failure, answer A) A {
	if failure == nil {
		return answer
	}
	return t.failed(failure)
}

// stamped gives each draft with no id the envelope of an event the node
// writes now.
func (n Node) stamped(runID string, lease int64, drafts []Draft) []event.Event {
	events := make([]event.Event, len(drafts))
	for i, e := range drafts {
		if e.ID == "" {
			e.V, e.RunID, e.ID, e.At = event.Format, runID, n.IDs(), event.FormatTime(n.Clock())
			e.Actor = event.Actor{ExecutorID: n.ExecutorID, Lease: lease}
		}
		events[i] = e
	}
	return events
}

// reconcile makes calls in order until one is refused.
func (n Node) reconcile(ctx context.Context, runID string, lease int64, calls []Reconcile) (*event.Failure, error) {
	for _, call := range calls {
		if failure, err := n.call(ctx, runID, lease, call); err != nil || failure != nil {
			return failure, err
		}
	}
	return nil, nil
}

func (n Node) call(ctx context.Context, runID string, lease int64, call Reconcile) (*event.Failure, error) {
	req := port.HeadRequest{RunID: runID}
	switch call.Op {
	case retireLease:
		retired, err := n.Stores.Lease.Release(context.WithoutCancel(ctx), port.ReleaseRequest{RunID: runID, Lease: lease, Retire: true})
		if err == nil && !retired.OK {
			return runBusy(runID), nil
		}
		return nil, err
	case deleteInbox:
		return nil, n.Stores.Inbox.Delete(ctx, req)
	case closeInbox:
		return nil, n.Stores.Inbox.Close(ctx, req)
	case deleteLog:
		return nil, n.Stores.LogStore.Delete(ctx, req)
	}
	switch blobs := n.Stores.Blobs; {
	case blobs == nil:
		return nil, nil
	case call.Op == closeBlobs:
		return nil, blobs.Close(ctx, req)
	default:
		return nil, blobs.Delete(ctx, port.DeleteBlobsRequest{RunID: runID, IDs: call.IDs, Except: call.Except})
	}
}
