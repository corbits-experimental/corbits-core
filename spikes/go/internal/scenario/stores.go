package scenario

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"intx/event"
	"intx/port"
)

// faults are how ops of the executors' stores answer, by "<port>.<op>".
type faults map[string]json.RawMessage

var errUnreachable = errors.New("unreachable")

// through answers op by its fault, or by call when it has none.
func through[T any](ctx context.Context, w *world, op string, call func() (T, error)) (T, error) {
	var out T
	w.mu.Lock()
	mode := w.faults[op]
	w.mu.Unlock()
	var name string
	var given struct{ Result json.RawMessage }
	if mode == nil || (json.Unmarshal(mode, &name) == nil && (name == "answers" || name == "owed")) {
		out, err := call()
		if appended, ok := any(&out).(*port.AppendResult); ok && name == "owed" {
			appended.Owed = appended.OK
		}
		return out, err
	}
	switch name {
	case "rejects":
		return out, errUnreachable
	case "hangs":
		<-ctx.Done()
		return out, errUnreachable
	}
	if err := json.Unmarshal(mode, &given); err != nil {
		return out, err
	}
	return out, json.Unmarshal(given.Result, &out)
}

// logStore is the scenario's log as the executors reach it: each entry of
// the starting log read back in its own format.
type logStore struct {
	port.LogStore
	w       *world
	formats map[int64]int
}

func (s logStore) Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	return through(ctx, s.w, "logStore.append", func() (port.AppendResult, error) { return s.append(ctx, req) })
}

func (s logStore) append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	s.w.locked(func() { s.w.ledger.appending(req) })
	res, err := s.LogStore.Append(ctx, req)
	if err != nil || !res.OK {
		return res, err
	}
	s.w.locked(func() {
		s.w.ledger.appended(req, res.Head)
		first := res.Head - int64(len(req.Events)) + 1
		switch {
		case s.w.ledger.starting:
		case len(req.Events) == 0:
			s.w.did("fence")
		case first == res.Head:
			s.w.did("log %d", first)
		default:
			s.w.did("log %d-%d", first, res.Head)
		}
	})
	return res, nil
}

func (s logStore) Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error) {
	return through(ctx, s.w, "logStore.read", func() ([]event.Event, error) {
		events, err := s.LogStore.Read(ctx, req)
		for i, e := range events {
			if v := s.formats[e.Seq]; v != 0 {
				events[i].V = v
			}
		}
		return events, err
	})
}

type inbox struct {
	port.Inbox
	w *world
}

func (in inbox) Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error) {
	return through(ctx, in.w, "inbox.pull", func() ([]port.NewInput, error) { return in.Inbox.Pull(ctx, req) })
}

func (in inbox) Ack(ctx context.Context, req port.AckRequest) error {
	_, err := through(ctx, in.w, "inbox.ack", func() (struct{}, error) {
		in.w.locked(func() { in.w.ledger.acking(req.InputIDs) })
		err := in.Inbox.Ack(ctx, req)
		for _, id := range req.InputIDs {
			if err == nil {
				in.w.locked(func() { in.w.did("ack %s", id) })
			}
		}
		return struct{}{}, err
	})
	return err
}

type blobs struct {
	port.Blobs
	w *world
}

func (b blobs) Put(ctx context.Context, req port.PutBlobRequest) (port.PutBlobResult, error) {
	res, err := b.Blobs.Put(ctx, req)
	b.w.locked(func() { b.w.did("put") })
	return res, err
}

// lease is one run's lease, the runner's own: its first lease is one more
// than the greatest in the starting log, each acquire hands out the next,
// and it is held until released or expired.
type lease struct {
	w      *world
	clock  time.Time
	last   int64
	holder int64            // the lease held, 0 when none is
	by     map[int64]string // executor by lease
}

func (l *lease) until(ttlMs int64) string {
	return event.FormatTime(l.clock.Add(time.Duration(ttlMs) * time.Millisecond))
}

func (l *lease) Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	return through(ctx, l.w, "lease.acquire", func() (res port.AcquireResult, err error) {
		l.w.locked(func() {
			if l.holder != 0 {
				res.HeldBy = l.by[l.holder]
				return
			}
			l.last++
			l.holder, l.by[l.last] = l.last, req.ExecutorID
			l.w.ledger.granted[req.ExecutorID] = l.last
			l.w.did("acquire")
			res = port.AcquireResult{OK: true, Lease: l.last, ExpiresAt: l.until(req.TTLMs)}
		})
		return res, nil
	})
}

func (l *lease) Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error) {
	return through(ctx, l.w, "lease.renew", func() (res port.RenewResult, err error) {
		l.w.locked(func() {
			if l.holder != req.Lease {
				res.Error = string(port.LeaseLost)
				return
			}
			res = port.RenewResult{OK: true, ExpiresAt: l.until(req.TTLMs)}
		})
		return res, nil
	})
}

func (l *lease) Release(ctx context.Context, req port.ReleaseRequest) (port.ReleaseResult, error) {
	return through(ctx, l.w, "lease.release", func() (res port.ReleaseResult, err error) {
		l.w.locked(func() {
			by, known := l.by[req.Lease]
			if !known {
				by = fmt.Sprint(req.Lease)
			}
			l.w.did("release")
			l.w.releases = append(l.w.releases, map[string]any{"executor": by, "unfinished": req.Unfinished})
			if l.holder == req.Lease {
				l.holder = 0
			}
			if res.OK = req.Lease == l.last; !res.OK {
				res.Error = string(port.LeaseLost)
			}
		})
		return res, nil
	})
}

// expire lets the lease go from its holder, as one that ran out would.
func (l *lease) expire() { l.w.locked(func() { l.holder = 0 }) }
