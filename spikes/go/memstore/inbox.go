package memstore

import (
	"context"
	"slices"
	"sync"
	"time"

	"intx/port"
)

// Inbox queues each run's inputs until they are acked.
type Inbox struct {
	mu     sync.Mutex
	queues map[string][]port.NewInput
	pushed map[string]chan struct{} // closed and replaced on each push
}

// NewInbox is an empty inbox.
func NewInbox() *Inbox {
	return &Inbox{queues: map[string][]port.NewInput{}, pushed: map[string]chan struct{}{}}
}

// Push queues an input; an id still queued keeps the first.
func (in *Inbox) Push(ctx context.Context, req port.PushRequest) (port.PushResult, error) {
	if err := ctx.Err(); err != nil {
		return port.PushResult{}, err
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	id := req.Input.Data.ID()
	q := in.queues[req.RunID]
	if !slices.ContainsFunc(q, func(n port.NewInput) bool { return n.Data.ID() == id }) {
		in.queues[req.RunID] = append(q, req.Input)
	}
	if ch, ok := in.pushed[req.RunID]; ok {
		close(ch)
		delete(in.pushed, req.RunID)
	}
	return port.PushResult{OK: true}, nil
}

// Pull delivers up to Max queued inputs without removing them, waiting up
// to WaitMs for one when none is queued.
func (in *Inbox) Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error) {
	deadline := time.After(time.Duration(req.WaitMs) * time.Millisecond)
	for {
		in.mu.Lock()
		q := in.queues[req.RunID]
		if len(q) > 0 || req.WaitMs == 0 {
			out := slices.Clone(q[:min(len(q), req.Max)])
			in.mu.Unlock()
			return out, nil
		}
		ch, ok := in.pushed[req.RunID]
		if !ok {
			ch = make(chan struct{})
			in.pushed[req.RunID] = ch
		}
		in.mu.Unlock()
		select {
		case <-ch:
		case <-deadline:
			return []port.NewInput{}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// Ack forgets the inputs named.
func (in *Inbox) Ack(ctx context.Context, req port.AckRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	in.queues[req.RunID] = slices.DeleteFunc(in.queues[req.RunID], func(n port.NewInput) bool {
		return slices.Contains(req.InputIDs, n.Data.ID())
	})
	return nil
}
