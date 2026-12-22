package memstore

import (
	"context"
	"time"
)

// wake lets waiters sleep until a store changes. Its store's lock guards it.
type wake struct{ ch chan struct{} }

// changed is closed when the store next changes.
func (w *wake) changed() <-chan struct{} {
	if w.ch == nil {
		w.ch = make(chan struct{})
	}
	return w.ch
}

// all wakes everyone who waits.
func (w *wake) all() {
	if w.ch != nil {
		close(w.ch)
		w.ch = nil
	}
}

// sleep waits for a change, or for the soonest of after, if any.
func sleep(ctx context.Context, changed <-chan struct{}, after []time.Duration) error {
	var timer <-chan time.Time
	if len(after) > 0 {
		soonest := after[0]
		for _, d := range after[1:] {
			soonest = min(soonest, d)
		}
		t := time.NewTimer(soonest)
		defer t.Stop()
		timer = t.C
	}
	select {
	case <-changed:
	case <-timer:
	case <-ctx.Done():
		return ctx.Err()
	}
	return nil
}
