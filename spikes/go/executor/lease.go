package executor

import (
	"context"
	"sync/atomic"
	"time"

	"intx/port"
)

// What a held lease has come to.
const (
	holding int32 = iota
	// unsure: this executor stopped by its own clock or for want of an
	// answer; the store may still count the lease its own.
	unsure
	// gone: the store said it is another's, so there is nothing to release.
	gone
)

// heldLease is a run's lease while one Run holds it, renewed at half its
// TTL. Losing it halts the run.
type heldLease struct {
	x       *Executor
	runID   string
	number  int64
	halt    context.CancelCauseFunc
	fate    atomic.Int32
	expires atomic.Int64 // when it runs out by this executor's clock, in ns
	stop    context.CancelFunc
}

// hold takes the run's lease, first asking for the one this executor may
// still hold; nil says another executor holds it.
func (x *Executor) hold(ctx context.Context, runID string, halt context.CancelCauseFunc) (*heldLease, error) {
	start := time.Now()
	number, ok, err := x.take(ctx, runID)
	if err != nil || !ok {
		return nil, err
	}
	h := &heldLease{x: x, runID: runID, number: number, halt: halt}
	h.expires.Store(start.Add(x.opts.LeaseTTL).UnixNano())
	renewing, stop := context.WithCancel(ctx)
	h.stop = stop
	go h.renewals(renewing)
	return h, nil
}

func (x *Executor) take(ctx context.Context, runID string) (int64, bool, error) {
	lease, ttl := x.opts.Ports.Lease, x.opts.LeaseTTL.Milliseconds()
	x.mu.Lock()
	own, ours := x.leases[runID]
	delete(x.leases, runID)
	x.mu.Unlock()
	if ours {
		renewed, err := lease.Renew(ctx, port.RenewRequest{RunID: runID, Lease: own, TTLMs: ttl})
		if err != nil {
			x.keepLease(runID, own)
			return 0, false, err
		}
		if renewed.OK {
			return own, true, nil
		}
	}
	got, err := lease.Acquire(ctx, port.AcquireRequest{RunID: runID, ExecutorID: x.opts.ExecutorID, TTLMs: ttl})
	return got.Lease, got.OK, err
}

func (x *Executor) keepLease(runID string, number int64) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.leases[runID] = number
}

// renewals asks at each half TTL, whether or not the last was answered, so
// a store that hangs does not keep the run past what it was granted.
func (h *heldLease) renewals(ctx context.Context) {
	t := time.NewTicker(h.x.opts.LeaseTTL / 2)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		sent := time.Now()
		if sent.UnixNano() >= h.expires.Load() {
			h.lose(unsure)
			return
		}
		go h.renew(ctx, sent)
	}
}

func (h *heldLease) renew(ctx context.Context, sent time.Time) {
	res, err := h.x.opts.Ports.Lease.Renew(ctx, port.RenewRequest{
		RunID: h.runID, Lease: h.number, TTLMs: h.x.opts.LeaseTTL.Milliseconds(),
	})
	switch {
	case err != nil && ctx.Err() == nil:
		h.lose(unsure)
	case err != nil:
	case !res.OK:
		h.lose(gone)
	default:
		until := sent.Add(h.x.opts.LeaseTTL).UnixNano()
		for {
			was := h.expires.Load()
			if was >= until || h.expires.CompareAndSwap(was, until) {
				return
			}
		}
	}
}

// lose halts the run. What the store said stands over what was guessed.
func (h *heldLease) lose(fate int32) {
	if fate == gone {
		h.fate.Store(gone)
	} else {
		h.fate.CompareAndSwap(holding, unsure)
	}
	h.halt(errLost)
}

// release lets the lease go, unfinished when the run is owed more work. A
// lease the store may still count as ours is kept for the next Run.
func (h *heldLease) release(ctx context.Context, unfinished bool) {
	h.stop()
	switch h.fate.Load() {
	case gone:
		return
	case unsure:
		h.x.keepLease(h.runID, h.number)
		return
	}
	_, err := h.x.opts.Ports.Lease.Release(context.WithoutCancel(ctx), port.ReleaseRequest{
		RunID: h.runID, Lease: h.number, Unfinished: unfinished,
	})
	if err != nil {
		h.x.keepLease(h.runID, h.number)
	}
}
