// Package node holds what a node does that an executor does not: starting
// a run by appending its run.started (§3.1).
package node

import (
	"context"
	"time"

	"intx/event"
	"intx/port"
)

// LogStore and Lease are what starting a run needs of those ports.
type LogStore interface {
	Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error)
	Head(ctx context.Context, req port.HeadRequest) (int64, error)
}

type Lease interface {
	Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error)
	Release(ctx context.Context, req port.ReleaseRequest) error
}

// Node is the node as starting a run sees it.
type Node struct {
	LogStore   LogStore
	Lease      Lease
	ExecutorID string
	Clock      func() time.Time
	IDs        func() string
	LeaseTTL   time.Duration
}

// Duty is a run to start, written as run.started's data.
type Duty = event.RunStartedData

// StartResult says what a start did.
type StartResult string

const (
	Started StartResult = "started"
	Exists  StartResult = "exists"
	Deleted StartResult = "deleted"
	Busy    StartResult = "busy"
)

// Start appends run.started alone at seq 1 under the run's lease, and
// releases the lease unfinished whenever the run has a log, so its first
// executor finds it.
func (n Node) Start(ctx context.Context, runID string, duty Duty) (StartResult, error) {
	ttl := n.LeaseTTL
	if ttl == 0 {
		ttl = 5 * time.Second
	}
	acquired, err := n.Lease.Acquire(ctx, port.AcquireRequest{RunID: runID, ExecutorID: n.ExecutorID, TTLMs: ttl.Milliseconds()})
	switch {
	case err != nil:
		return "", err
	case acquired.Retired:
		return Deleted, nil
	case !acquired.OK:
		return Busy, nil
	}
	result, err := n.appendStarted(ctx, runID, duty, acquired.Lease)
	release := port.ReleaseRequest{RunID: runID, Lease: acquired.Lease, Unfinished: result == Started || result == Exists}
	if rerr := n.Lease.Release(context.WithoutCancel(ctx), release); err == nil {
		err = rerr
	}
	return result, err
}

func (n Node) appendStarted(ctx context.Context, runID string, duty Duty, lease int64) (StartResult, error) {
	head, err := n.LogStore.Head(ctx, port.HeadRequest{RunID: runID})
	if err != nil || head > 0 {
		return Exists, err
	}
	zero := int64(0)
	e := event.Event{
		V: event.Format, RunID: runID, ID: n.IDs(), At: event.FormatTime(n.Clock()),
		Actor: event.Actor{ExecutorID: n.ExecutorID, Lease: lease}, Kind: event.KindRunStarted, Data: duty,
	}
	res, err := n.LogStore.Append(ctx, port.AppendRequest{RunID: runID, ExpectedSeq: &zero, Lease: lease, Events: []event.Event{e}})
	switch {
	case err != nil:
		return "", err
	case res.OK:
		return Started, nil
	case res.Error == port.SequenceConflict:
		return Exists, nil
	}
	return Busy, nil
}
