package memstore

import (
	"cmp"
	"context"
	"slices"
	"sync"
	"time"

	"intx/event"
	"intx/payload"
	"intx/port"
)

// Inbox queues each run's inputs until they are acked.
type Inbox struct {
	mu     sync.Mutex
	clock  func() time.Time
	queues map[string][]queued
	closed map[string]bool
	wake   wake
}

type queued struct {
	input port.NewInput
	due   time.Time
}

// NewInbox is an empty inbox that reads the time from clock, time.Now when
// nil.
func NewInbox(clock func() time.Time) *Inbox {
	return &Inbox{clock: orNow(clock), queues: map[string][]queued{}, closed: map[string]bool{}}
}

// Push queues an input; an id still queued keeps the first.
func (in *Inbox) Push(ctx context.Context, req port.PushRequest) (port.PushResult, error) {
	if err := ctx.Err(); err != nil {
		return port.PushResult{}, err
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.closed[req.RunID] {
		refused := (&port.RunClosed{RunID: req.RunID}).Failure()
		return port.PushResult{Error: &refused}, nil
	}
	due := in.clock()
	if req.NotBefore != "" {
		at, err := event.ParseTime(req.NotBefore)
		if err != nil {
			return port.PushResult{}, err
		}
		due = at
	}
	q := in.queues[req.RunID]
	if !slices.ContainsFunc(q, func(o queued) bool { return o.input.Data.ID() == req.Input.Data.ID() }) {
		in.queues[req.RunID] = append(q, queued{req.Input, due})
		in.wake.all()
	}
	return port.PushResult{OK: true}, nil
}

// due are the run's inputs that may be pulled, and how long until each of
// the others.
func (in *Inbox) due(runID string) (inputs []port.NewInput, after []time.Duration) {
	now := in.clock()
	for _, q := range in.queues[runID] {
		if q.due.After(now) {
			after = append(after, q.due.Sub(now))
		} else {
			inputs = append(inputs, q.input)
		}
	}
	return inputs, after
}

// Pull delivers up to Max due inputs without removing them, waiting up to
// WaitMs for one when none is.
func (in *Inbox) Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(ms(req.WaitMs))
	for {
		in.mu.Lock()
		inputs, after := in.due(req.RunID)
		closed, changed := in.closed[req.RunID], in.wake.changed()
		in.mu.Unlock()
		left := time.Until(deadline)
		if len(inputs) > 0 || closed || left <= 0 {
			inputs = within(inputs[:min(len(inputs), req.Max)], req.MaxBytes, payload.OfInput)
			return append([]port.NewInput{}, inputs...), nil
		}
		if err := sleep(ctx, changed, append(after, left)); err != nil {
			return nil, err
		}
	}
}

// Ack forgets the inputs named.
func (in *Inbox) Ack(ctx context.Context, req port.AckRequest) error {
	return in.change(ctx, func() {
		left := slices.DeleteFunc(in.queues[req.RunID], func(q queued) bool {
			return slices.Contains(req.InputIDs, q.input.Data.ID())
		})
		if in.queues[req.RunID] = left; len(left) == 0 {
			delete(in.queues, req.RunID)
		}
	})
}

func (in *Inbox) change(ctx context.Context, f func()) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	f()
	return nil
}

// Waiting lists the runs with an input due, the one due longest first.
func (in *Inbox) Waiting(ctx context.Context, req port.WaitingRequest) ([]port.Waiting, error) {
	found := []port.Waiting{}
	err := in.change(ctx, func() {
		now := in.clock()
		for id, queue := range in.queues {
			if req.RunID != "" && id != req.RunID {
				continue
			}
			first := slices.MinFunc(queue, func(a, b queued) int { return a.due.Compare(b.due) })
			if !first.due.After(now) {
				found = append(found, port.Waiting{RunID: id, WaitedMs: now.Sub(first.due).Milliseconds()})
			}
		}
	})
	slices.SortFunc(found, func(a, b port.Waiting) int {
		return cmp.Or(cmp.Compare(b.WaitedMs, a.WaitedMs), cmp.Compare(a.RunID, b.RunID))
	})
	return found[:min(len(found), req.Limit)], err
}

// Listen waits for a push, or for a queued input to fall due.
func (in *Inbox) Listen(ctx context.Context) error {
	var after []time.Duration
	var changed <-chan struct{}
	err := in.change(ctx, func() {
		for id := range in.queues {
			_, later := in.due(id)
			after = append(after, later...)
		}
		changed = in.wake.changed()
	})
	if err != nil {
		return err
	}
	return sleep(ctx, changed, after)
}

// Delete empties a run's queue.
func (in *Inbox) Delete(ctx context.Context, req port.HeadRequest) error {
	return in.change(ctx, func() { delete(in.queues, req.RunID) })
}

// Close empties a run's queue and refuses every later push into it.
func (in *Inbox) Close(ctx context.Context, req port.HeadRequest) error {
	return in.change(ctx, func() {
		in.closed[req.RunID] = true
		delete(in.queues, req.RunID)
		in.wake.all()
	})
}
