package node

import (
	"context"

	"intx/event"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// Duty is a run to start, written as run.started's data.
type Duty = event.RunStartedData

// StartResult says what a start did.
type StartResult string

const (
	Started StartResult = "started"
	Exists  StartResult = "exists"
	Deleted StartResult = "deleted"
	Busy    StartResult = "busy"
	// TooLarge and BlobNotHeld refuse a first event over the most bytes one
	// may be, and one naming bytes nobody put into the run.
	TooLarge    StartResult = "too-large"
	BlobNotHeld StartResult = "blob-not-held"
)

// Start appends run.started alone at seq 1 under the run's lease, and
// releases the lease unfinished whenever the run has a log, so its first
// executor finds it. What it put into the run's blobs it takes back unless
// it started the run.
func (n Node) Start(ctx context.Context, runID string, duty Duty) (StartResult, error) {
	at, id := event.FormatTime(n.Clock()), n.IDs()
	blobs := n.Stores.Blobs
	var puts *takingBack
	if blobs != nil {
		puts = &takingBack{Blobs: blobs}
		blobs = puts
	}
	first := func(ctx context.Context, lease int64, _ bool) (*First, error) {
		draft := payload.Of(event.Event{Kind: event.KindRunStarted, Data: duty})
		draft = payload.Event{"kind": draft["kind"], "data": draft["data"]}
		draft, err := handOffStart(ctx, blobs, runID, duty, draft)
		if err != nil {
			return nil, err
		}
		spilled, refused, err := n.spill(ctx, blobs, runID, draft, 0)
		if err != nil {
			return nil, err
		}
		if refused != nil {
			return &First{Refused: StartResult(refused.Code)}, nil
		}
		events, err := payload.Parsed([]payload.Event{spilled})
		if err != nil {
			return nil, err
		}
		e := &events[0]
		e.V, e.RunID, e.ID, e.At = event.Format, runID, id, at
		e.Actor = event.Actor{ExecutorID: n.ExecutorID, Lease: lease}
		return &First{Events: events}, nil
	}
	result, err := n.appendFirst(ctx, runID, first, false)
	if puts != nil && result != Started {
		if back := puts.unput(ctx, runID); err == nil {
			err = back
		}
	}
	return result, err
}

// handOffStart gives a child its own copy of the bytes its start names,
// which its parent holds.
func handOffStart(ctx context.Context, blobs port.Blobs, runID string, duty Duty, draft payload.Event) (payload.Event, error) {
	link, ok := state.ParentOf(&duty.Trigger)
	if !ok {
		return draft, nil
	}
	return payload.HandOff(ctx, blobs, link.ParentRunID, runID, draft)
}

// appendFirst appends the first events of a run, which first makes under
// the run's lease, told whether the run has no log yet.
func (n Node) appendFirst(
	ctx context.Context, runID string, first func(ctx context.Context, lease int64, fresh bool) (*First, error), fork bool,
) (StartResult, error) {
	judge := func(ctx context.Context, lease LeaseAnswer) (Verdict[StartResult], error) {
		facts := FirstFacts{Lease: lease}
		if lease.Held == 0 {
			return StartFirst(facts, fork), nil
		}
		head, err := n.Stores.LogStore.Head(ctx, port.HeadRequest{RunID: runID})
		if err != nil {
			return Verdict[StartResult]{}, err
		}
		if facts.Fresh = head == 0; facts.Fresh || fork {
			if facts.First, err = first(ctx, lease.Held, facts.Fresh); err != nil {
				return Verdict[StartResult]{}, err
			}
		}
		return StartFirst(facts, fork), nil
	}
	failed := func(*event.Failure) StartResult { return Busy }
	return task[StartResult]{runID: runID, ttl: n.ttl(), judge: judge, failed: failed}.run(ctx, n)
}
