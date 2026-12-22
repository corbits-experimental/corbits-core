package memstore

import (
	"cmp"
	"context"
	"slices"
	"sync"
	"time"

	"intx/event"
	"intx/port"
)

// Lease hands out each run's leases as increasing integers, the first 1.
type Lease struct {
	mu    sync.Mutex
	clock func() time.Time
	runs  map[string]*leaseRow
	wake  wake
}

type leaseRow struct {
	lease   int64
	holder  string    // empty once released
	expires time.Time // or when it was released unfinished; zero once finished
	retired bool
}

// NewLease reads the time from clock, time.Now when nil.
func NewLease(clock func() time.Time) *Lease {
	return &Lease{clock: orNow(clock), runs: map[string]*leaseRow{}}
}

func orNow(clock func() time.Time) func() time.Time {
	if clock == nil {
		return time.Now
	}
	return clock
}

func ms(n int64) time.Duration { return time.Duration(n) * time.Millisecond }

func (r *leaseRow) held(now time.Time) bool { return r.holder != "" && now.Before(r.expires) }

// Acquire hands the lease to the executor asking unless another holds it
// unexpired, under a lease greater than every one before.
func (l *Lease) Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	if err := ctx.Err(); err != nil {
		return port.AcquireResult{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r, now := l.runs[req.RunID], l.clock()
	switch {
	case r == nil:
		r = &leaseRow{}
		l.runs[req.RunID] = r
	case r.retired:
		return port.AcquireResult{Retired: true}, nil
	case r.held(now):
		return port.AcquireResult{HeldBy: r.holder}, nil
	}
	r.lease++
	r.holder, r.expires = req.ExecutorID, now.Add(ms(req.TTLMs))
	return port.AcquireResult{OK: true, Lease: r.lease, ExpiresAt: event.FormatTime(r.expires)}, nil
}

// Renew extends the holder's lease while it is unexpired.
func (l *Lease) Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error) {
	if err := ctx.Err(); err != nil {
		return port.RenewResult{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r, now := l.runs[req.RunID], l.clock()
	if r == nil || r.lease != req.Lease || !r.held(now) {
		return port.RenewResult{Error: string(port.LeaseLost)}, nil
	}
	r.expires = now.Add(ms(req.TTLMs))
	return port.RenewResult{OK: true, ExpiresAt: event.FormatTime(r.expires)}, nil
}

// Release lets go of the run's newest lease, for good when it retires it.
// One released already stays as it was, but may still be retired.
func (l *Lease) Release(ctx context.Context, req port.ReleaseRequest) (port.ReleaseResult, error) {
	if err := ctx.Err(); err != nil {
		return port.ReleaseResult{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r := l.runs[req.RunID]
	switch {
	case r == nil || r.lease != req.Lease:
		return port.ReleaseResult{Error: string(port.LeaseLost)}, nil
	case r.holder == "" && !req.Retire:
		return port.ReleaseResult{OK: true}, nil
	}
	r.holder, r.expires, r.retired = "", time.Time{}, r.retired || req.Retire
	if req.Unfinished && !r.retired {
		r.expires = l.clock()
		l.wake.all()
	}
	return port.ReleaseResult{OK: true}, nil
}

// Abandoned lists the runs left for the next holder, the longest first.
func (l *Lease) Abandoned(ctx context.Context, req port.AbandonedRequest) ([]port.Abandoned, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now, found := l.clock(), []port.Abandoned{}
	for id, r := range l.runs {
		if (req.RunID == "" || id == req.RunID) && !r.expires.IsZero() && !now.Before(r.expires) {
			found = append(found, port.Abandoned{RunID: id, Lease: r.lease, WaitedMs: now.Sub(r.expires).Milliseconds()})
		}
	}
	slices.SortFunc(found, func(a, b port.Abandoned) int {
		return cmp.Or(cmp.Compare(b.WaitedMs, a.WaitedMs), cmp.Compare(a.RunID, b.RunID))
	})
	return found[:min(len(found), req.Limit)], nil
}

// Holder is who holds the run's lease now.
func (l *Lease) Holder(ctx context.Context, req port.HeadRequest) (*port.Holder, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r := l.runs[req.RunID]
	if r == nil || !r.held(l.clock()) {
		return nil, nil
	}
	return &port.Holder{ExecutorID: r.holder, Lease: r.lease, ExpiresAt: event.FormatTime(r.expires)}, nil
}

// Listen waits for a lease to be released unfinished or to run out.
func (l *Lease) Listen(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	l.mu.Lock()
	now, changed := l.clock(), l.wake.changed()
	var after []time.Duration
	for _, r := range l.runs {
		if r.held(now) {
			after = append(after, r.expires.Sub(now))
		}
	}
	l.mu.Unlock()
	return sleep(ctx, changed, after)
}
