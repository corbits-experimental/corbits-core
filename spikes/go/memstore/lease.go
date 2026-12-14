package memstore

import (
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
}

type leaseRow struct {
	lease       int64
	holder      string
	expires     time.Time
	unfinished  bool
	abandonedAt time.Time
	retired     bool
}

// NewLease reads the time from clock, time.Now when nil.
func NewLease(clock func() time.Time) *Lease {
	if clock == nil {
		clock = time.Now
	}
	return &Lease{clock: clock, runs: map[string]*leaseRow{}}
}

func (l *Lease) row(id string) *leaseRow {
	r, ok := l.runs[id]
	if !ok {
		r = &leaseRow{}
		l.runs[id] = r
	}
	return r
}

// Acquire hands the lease to the executor asking unless another holds it
// unexpired, under a lease greater than every one before.
func (l *Lease) Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	if err := ctx.Err(); err != nil {
		return port.AcquireResult{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r, now := l.row(req.RunID), l.clock()
	switch {
	case r.retired:
		return port.AcquireResult{Retired: true}, nil
	case r.holder != "" && now.Before(r.expires):
		return port.AcquireResult{HeldBy: r.holder}, nil
	}
	r.lease++
	r.holder, r.unfinished = req.ExecutorID, false
	r.expires = now.Add(time.Duration(req.TTLMs) * time.Millisecond)
	return port.AcquireResult{OK: true, Lease: r.lease, ExpiresAt: event.FormatTime(r.expires)}, nil
}

// Renew extends the holder's lease while it is unexpired.
func (l *Lease) Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error) {
	if err := ctx.Err(); err != nil {
		return port.RenewResult{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r, now := l.row(req.RunID), l.clock()
	if r.holder == "" || r.lease != req.Lease || !now.Before(r.expires) {
		return port.RenewResult{Error: "LeaseLost"}, nil
	}
	r.expires = now.Add(time.Duration(req.TTLMs) * time.Millisecond)
	return port.RenewResult{OK: true, ExpiresAt: event.FormatTime(r.expires)}, nil
}

// Release frees the lease; only the holder's release counts.
func (l *Lease) Release(ctx context.Context, req port.ReleaseRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	r := l.row(req.RunID)
	if r.holder == "" || r.lease != req.Lease {
		return nil
	}
	r.holder, r.unfinished, r.retired = "", req.Unfinished, r.retired || req.Retire
	r.abandonedAt = l.clock()
	return nil
}

// Abandoned lists runs left for the next holder, the longest first.
func (l *Lease) Abandoned(ctx context.Context, req port.AbandonedRequest) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	type found struct {
		id    string
		since time.Time
	}
	var runs []found
	for id, r := range l.runs {
		switch {
		case r.retired:
		case r.holder == "" && r.unfinished:
			runs = append(runs, found{id, r.abandonedAt})
		case r.holder != "" && !now.Before(r.expires):
			runs = append(runs, found{id, r.expires})
		}
	}
	slices.SortFunc(runs, func(a, b found) int { return a.since.Compare(b.since) })
	ids := make([]string, 0, min(len(runs), req.Limit))
	for _, f := range runs[:min(len(runs), req.Limit)] {
		ids = append(ids, f.id)
	}
	return ids, nil
}
