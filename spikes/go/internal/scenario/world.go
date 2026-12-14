package scenario

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"testing/synctest"
	"time"

	"intx/event"
	"intx/executor"
	"intx/port"
)

// world is what a scenario scripts around the executor: driven ports that
// answer when told, and what the executor did to them and to the lease.
// Nothing in it moves by wall time, so the executor only ever waits on the
// world, and the world moves one step at a time once the executor rests.
// It runs in a synctest bubble, whose Wait returns once every goroutine
// but the caller's is blocked on another in the bubble: the executor has
// done all it can without the world.
type world struct {
	mu       sync.Mutex
	calls    []*call
	releases []any
	problems []string
	scripts  map[string]Scripts
}

func newWorld(scripts map[string]Scripts) *world {
	return &world{scripts: maps.Clone(scripts)}
}

func (w *world) problem(format string, args ...any) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.problems = append(w.problems, fmt.Sprintf(format, args...))
}

// settle rests, then answers each call due an answer at a rest, the
// earliest made first, resting after each.
func (w *world) settle() {
	for {
		synctest.Wait()
		c := w.find(func(c *call) bool { return c.auto && !c.done })
		if c == nil {
			return
		}
		w.deliver(c)
	}
}

// answer answers the earliest held call of an intent.
func (w *world) answer(intentID string) {
	c := w.find(func(c *call) bool {
		return c.intentID == intentID && !c.done && !c.auto && c.script != nil && !c.script.Hang
	})
	if c == nil {
		w.problem("no held call of %s to answer", intentID)
		return
	}
	w.deliver(c)
}

// find is the earliest call made that match holds for.
func (w *world) find(match func(*call) bool) *call {
	w.mu.Lock()
	defer w.mu.Unlock()
	if i := slices.IndexFunc(w.calls, match); i >= 0 {
		return w.calls[i]
	}
	return nil
}

// call is one driven port call, as the world saw it made.
type call struct {
	executor, port, op, intentID string
	input, context               any
	aborted, done, auto          bool
	script                       *Script
	answered                     chan Script
}

// record is the call as a scenario writes it.
func (c *call) record() map[string]any {
	return map[string]any{
		"executor": c.executor, "port": c.port, "op": c.op, "intentId": c.intentID,
		"input": c.input, "context": c.context, "aborted": c.aborted,
	}
}

// deliver answers c by its script, unless it has its answer already.
func (w *world) deliver(c *call) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if c.done {
		return
	}
	c.done = true
	c.answered <- *c.script
}

// driven is a driven port of the world, given to one executor.
type driven struct {
	w              *world
	executor, port string
}

// Call makes a call, recorded as it is made, and answers it as the
// scenario scripts its intent; a call whose ctx is done first answers
// aborted at once, as every driven op must.
func (d driven) Call(ctx context.Context, op string, input json.RawMessage, pc port.Context) executor.Answer {
	c, err := d.w.made(d, op, input, pc)
	if err != nil {
		return func() (json.RawMessage, error) { return nil, err }
	}
	return func() (json.RawMessage, error) {
		select {
		case script := <-c.answered:
			return script.result()
		case <-ctx.Done():
		}
		d.w.mu.Lock()
		defer d.w.mu.Unlock()
		if c.done {
			return (<-c.answered).result()
		}
		c.done, c.aborted = true, true
		return nil, port.Aborted()
	}
}

// made records a call and takes its script.
func (w *world) made(d driven, op string, input json.RawMessage, pc port.Context) (*call, error) {
	var in any
	if err := json.Unmarshal(input, &in); err != nil {
		return nil, err
	}
	pcJSON, err := asJSON(pc)
	if err != nil {
		return nil, err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	c := &call{
		executor: d.executor, port: d.port, op: op, intentID: pc.IntentID,
		input: in, context: pcJSON, answered: make(chan Script, 1),
	}
	if scripts := w.scripts[pc.IntentID]; len(scripts) > 0 {
		c.script, w.scripts[pc.IntentID] = &scripts[0], scripts[1:]
		c.auto = !c.script.Hang && !c.script.Held
	} else {
		w.problems = append(w.problems, fmt.Sprintf("%s called %s.%s for %s, unscripted", d.executor, d.port, op, pc.IntentID))
	}
	w.calls = append(w.calls, c)
	return c, nil
}

// result is the op's answer as its script gives it.
func (s Script) result() (json.RawMessage, error) {
	switch {
	case s.Throws != nil:
		return nil, errors.New(*s.Throws)
	case s.Answer.OK:
		return s.Answer.Output, nil
	}
	return nil, *s.Answer.Error
}

// ports are the driven ports given to an executor: those named, or every
// one.
func (w *world) ports(executorID string, given *[]string) map[string]executor.Driven {
	names := event.DrivenPorts()
	if given != nil {
		names = *given
	}
	out := map[string]executor.Driven{}
	for _, name := range names {
		out[name] = driven{w, executorID, name}
	}
	return out
}

// lease is one run's lease, the runner's own: its first lease is one more
// than the greatest in the starting log, each acquire hands out the next,
// and it is held until released or expired.
type lease struct {
	w      *world
	clock  time.Time
	mu     sync.Mutex
	next   int64
	holder int64            // the lease held, 0 when none is
	by     map[int64]string // executor by lease
}

func newLease(w *world, clock time.Time, greatest int64) *lease {
	return &lease{w: w, clock: clock, next: greatest, by: map[int64]string{}}
}

func (l *lease) Acquire(_ context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.holder != 0 {
		return port.AcquireResult{HeldBy: l.by[l.holder]}, nil
	}
	l.next++
	l.holder = l.next
	l.by[l.holder] = req.ExecutorID
	expires := l.clock.Add(time.Duration(req.TTLMs) * time.Millisecond)
	return port.AcquireResult{OK: true, Lease: l.holder, ExpiresAt: event.FormatTime(expires)}, nil
}

func (l *lease) Renew(_ context.Context, req port.RenewRequest) (port.RenewResult, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.holder != req.Lease {
		return port.RenewResult{Error: string(port.LeaseLost)}, nil
	}
	expires := l.clock.Add(time.Duration(req.TTLMs) * time.Millisecond)
	return port.RenewResult{OK: true, ExpiresAt: event.FormatTime(expires)}, nil
}

func (l *lease) Release(_ context.Context, req port.ReleaseRequest) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	by := l.by[req.Lease]
	l.w.mu.Lock()
	l.w.releases = append(l.w.releases, map[string]any{"executor": by, "unfinished": req.Unfinished})
	l.w.mu.Unlock()
	if l.holder == req.Lease {
		l.holder = 0
	}
	return nil
}

// expire lets the lease go from its holder, as one that ran out would.
func (l *lease) expire() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.holder = 0
}
