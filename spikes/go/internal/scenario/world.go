package scenario

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"slices"
	"sync"
	"testing/synctest"

	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/port"
)

// world is what a scenario scripts around the executor: driven ports that
// answer when told, and what the executor did to them and to its stores.
// Nothing in it moves by wall time, so the executor only ever waits on the
// world, and the world moves one step at a time once the executor rests.
// It runs in a synctest bubble, whose Wait returns once every goroutine
// but the caller's is blocked on another in the bubble: the executor has
// done all it can without the world.
type world struct {
	mu       sync.Mutex
	ledger   *ledger
	faults   faults
	calls    []*call
	releases []map[string]any
	order    []string
	problems []string
	scripts  map[string]Scripts
	closed   chan struct{} // ends the calls that no abort ends
}

func newWorld(scripts map[string]Scripts) *world {
	w := &world{
		scripts: maps.Clone(scripts), faults: faults{}, closed: make(chan struct{}),
		releases: []map[string]any{}, order: []string{}, problems: []string{},
	}
	w.ledger = newLedger(w)
	return w
}

func (w *world) locked(f func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	f()
}

// wrong records a problem, and did what was done, with the lock held.
func (w *world) wrong(format string, args ...any) {
	w.problems = append(w.problems, fmt.Sprintf(format, args...))
}

func (w *world) did(format string, args ...any) {
	w.order = append(w.order, fmt.Sprintf(format, args...))
}

func (w *world) problem(format string, args ...any) { w.locked(func() { w.wrong(format, args...) }) }

// call is one driven call, as the world saw it made.
type call struct {
	executor, port, op, intentID string
	input, context               any
	aborted, done, auto          bool
	script                       *Script
	answered                     chan struct{}
}

// settle rests, then answers each call due an answer at a rest, the one
// whose intent is lowest in the log first, resting after each.
func (w *world) settle() {
	for {
		synctest.Wait()
		due := w.find(func(c *call) bool { return c.auto && !c.done })
		if len(due) == 0 {
			return
		}
		w.deliver(slices.MinFunc(due, func(a, b *call) int { return int(w.seqOf(a) - w.seqOf(b)) }))
	}
}

func (w *world) seqOf(c *call) int64 {
	if seq, ok := w.ledger.intents[c.intentID]; ok {
		return seq
	}
	return math.MaxInt32
}

// answer answers the earliest held call of an intent.
func (w *world) answer(intentID string) {
	held := w.find(func(c *call) bool {
		return c.intentID == intentID && !c.done && !c.auto && c.script != nil && !c.script.Hang
	})
	if len(held) == 0 {
		w.problem("no held call of %s to answer [scenario.step.answer]", intentID)
		return
	}
	w.deliver(held[0])
}

// find is the calls made that match holds for, in the order made.
func (w *world) find(match func(*call) bool) (found []*call) {
	w.locked(func() {
		for _, c := range w.calls {
			if match(c) {
				found = append(found, c)
			}
		}
	})
	return found
}

// deliver lets c answer by its script.
func (w *world) deliver(c *call) {
	w.locked(func() {
		c.done = true
		close(c.answered)
	})
}

// driven is a driven port of the world, given to one executor.
type driven struct {
	w              *world
	executor, port string
}

func (d driven) Call(ctx context.Context, op string, input json.RawMessage, pc port.Context) executor.Answer {
	return d.w.call(ctx, call{executor: d.executor, port: d.port, op: op}, input, pc)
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

// adapters are those of the modules given to an executor.
func (w *world) adapters(executorID string, given map[string]AdapterScript) map[string]executor.Adapter {
	out := map[string]executor.Adapter{}
	for name, script := range given {
		ops := script.Ops
		if script.All {
			ops = slices.Collect(maps.Keys(fixture.Module(name).Ops))
		}
		out[name] = executor.Adapter{}
		for _, op := range ops {
			out[name][op] = func(ctx context.Context, input json.RawMessage, pc port.Context) executor.Answer {
				return w.call(ctx, call{executor: executorID, port: name, op: op}, input, pc)
			}
		}
	}
	return out
}

// call records a call as it is made, and answers it as the scenario
// scripts its intent; one whose ctx is done first answers aborted at once,
// as every driven op must, unless it is deaf.
func (w *world) call(ctx context.Context, made call, input json.RawMessage, pc port.Context) executor.Answer {
	c := &made
	c.intentID, c.answered = pc.IntentID, make(chan struct{})
	c.input, c.context = mustJSON(input), mustJSON(pc)
	w.locked(func() {
		named := fmt.Sprintf("%s called %s.%s for %s", c.executor, c.port, c.op, c.intentID)
		if scripts := w.scripts[c.intentID]; len(scripts) > 0 {
			c.script, w.scripts[c.intentID] = &scripts[0], scripts[1:]
			c.auto = !c.script.Hang && !c.script.Held
		} else {
			w.wrong("%s, unscripted [scenario.call.unscripted]", named)
		}
		w.ledger.calling(c.executor, c.intentID, named)
		w.calls = append(w.calls, c)
		w.did("call %s", c.intentID)
	})
	return func() (executor.Output, error) {
		select {
		case <-c.answered:
		case <-ctx.Done():
			if w.abort(c) {
				return executor.Output{}, port.Aborted()
			}
			select {
			case <-c.answered:
			case <-w.closed:
				return executor.Output{}, port.Aborted()
			}
		}
		out, err := c.script.result(ctx, pc.Bytes)
		w.locked(func() {
			if !c.aborted {
				w.did("answer %s", c.intentID)
			}
		})
		return out, err
	}
}

// abort records that c's ctx was done, and says whether that ends it.
func (w *world) abort(c *call) (ends bool) {
	w.locked(func() {
		if c.done {
			return
		}
		c.aborted = true
		w.did("abort %s", c.intentID)
		ends = c.script == nil || !c.script.Deaf
		c.done = ends
	})
	return ends
}

// result is the op's answer as its script gives it.
func (s Script) result(ctx context.Context, bytes port.BytesReader) (executor.Output, error) {
	if s.Reads != nil {
		var d port.BlobDescriptor
		if err := json.Unmarshal(s.Reads, &d); err != nil {
			return executor.Output{}, err
		}
		content, err := bytes.Open(ctx, d, nil)
		if err == nil {
			_, err = io.Copy(io.Discard, content)
		}
		if err != nil {
			return executor.Output{}, err
		}
	}
	switch {
	case s.Throws != nil:
		return executor.Output{}, errors.New(*s.Throws)
	case s.Answer.OK:
		return expanded(s.Answer.Output)
	}
	return executor.Output{}, *s.Answer.Error
}
