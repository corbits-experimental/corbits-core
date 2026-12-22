// Package node holds what a node does that an executor does not: it starts,
// forks and removes runs, brings them their inputs, and settles a run that
// no executor serves.
package node

import (
	"cmp"
	"context"
	"errors"
	"time"

	"intx/event"
	"intx/name"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// Node is a node on its stores. SpillOver is the most bytes a value stays
// in its event at, payload.SpillOver when nil.
type Node struct {
	Stores     port.Stores
	Codec      *event.Codec
	ExecutorID string
	Clock      func() time.Time
	IDs        func() string
	LeaseTTL   time.Duration
	SpillOver  *int
}

// startTTL is how long a node takes a run's lease for to start or settle
// it, unless it is told otherwise; removeTTL, to erase or delete it.
const (
	startTTL  = 5 * time.Second
	removeTTL = 30 * time.Second
)

// EnvelopeBytes is the room left in an input for the envelope its executor
// gives it.
const EnvelopeBytes = 1024

func (n Node) ttl() time.Duration { return cmp.Or(n.LeaseTTL, startTTL) }

func (n Node) over() int {
	if n.SpillOver != nil {
		return *n.SpillOver
	}
	return payload.SpillOver
}

// read is a run's log as its store holds it, values still in their blobs.
func (n Node) read(ctx context.Context, runID string) ([]event.Event, error) {
	return n.Stores.LogStore.Read(ctx, port.ReadRequest{RunID: runID})
}

// State folds a run's log, its values read back from their blobs. A run
// with no log has a state with no head.
func (n Node) State(ctx context.Context, runID string) (*state.Run, error) {
	head, err := n.Stores.LogStore.Head(ctx, port.HeadRequest{RunID: runID})
	if err != nil || head == 0 {
		return state.New(), err
	}
	events, err := n.read(ctx, runID)
	if err != nil {
		return nil, err
	}
	if n.Stores.Blobs != nil {
		stored := payload.All(events)
		filled, _, err := payload.Fill(ctx, n.Stores.Blobs, runID, stored, payload.ErasedBy(stored))
		if err != nil {
			return nil, err
		}
		if events, err = payload.Parsed(filled); err != nil {
			return nil, err
		}
	}
	return state.Fold(nil, events), nil
}

func checkRunID(value string) *event.Failure {
	if name.IsID(value) {
		return nil
	}
	return refuse("invalid-request", "run id: %q is not 1 to 128 letters, digits, _ and -", value)
}

// spill puts what e holds over the node's limit into the run's blobs, and
// answers it as stored. room is how many more bytes a store will add.
func (n Node) spill(ctx context.Context, blobs port.Blobs, runID string, e payload.Event, room int) (payload.Event, *event.Failure, error) {
	var over *int
	if blobs != nil {
		limit := n.over()
		over = &limit
	}
	if large := payload.TooLarge(e, over, room); large != "" {
		return nil, refuse(string(TooLarge), "%s", large), nil
	}
	unheld, err := payload.Unheld(ctx, blobs, runID, e)
	switch {
	case err != nil:
		return nil, nil, err
	case unheld != "":
		return nil, refuse(string(BlobNotHeld), "%s", unheld), nil
	case blobs == nil:
		return e, nil, nil
	}
	e, err = payload.Spill(ctx, blobs, runID, e, *over)
	return e, nil, err
}

// takingBack remembers what is put through it, to delete again.
type takingBack struct {
	port.Blobs
	ids []string
}

func (t *takingBack) Put(ctx context.Context, req port.PutBlobRequest) (port.PutBlobResult, error) {
	put, err := t.Blobs.Put(ctx, req)
	if err == nil {
		t.ids = append(t.ids, put.Blob)
	}
	return put, err
}

func (t *takingBack) unput(ctx context.Context, runID string) error {
	if len(t.ids) == 0 {
		return nil
	}
	return t.Delete(context.WithoutCancel(ctx), port.DeleteBlobsRequest{RunID: runID, IDs: &t.ids})
}

func isClosed(err error) bool {
	var closed *port.RunClosed
	return errors.As(err, &closed)
}
