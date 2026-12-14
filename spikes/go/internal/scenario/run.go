package scenario

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"intx/event"
	"intx/executor"
	"intx/memstore"
	"intx/port"
	"intx/state"
	"intx/transition"
)

const (
	defaultLeaseTTL = 60 * time.Second
	// A run that does not return in this long stopped on something the
	// world will never do.
	awaitTimeout = 10 * time.Second
)

// stage is one scenario in progress: its stores, its world, and its
// executors, made on first use.
type stage struct {
	s         Scenario
	codec     *event.Codec
	clock     time.Time
	w         *world
	director  *director
	log       *memstore.LogStore
	inbox     *memstore.Inbox
	lease     *lease
	executors map[string]*executor.Executor
	runs      []chan any          // each run's result, in step order
	latest    map[string]chan any // each executor's last run
}

// Run performs a scenario on this spike's executor and returns every way
// the executor strays from it; none means it passes. It must be called in
// a synctest bubble (testing/synctest), so it can tell when the executor
// rests, and so a lease renewal waits on the bubble's clock.
func Run(s Scenario, codec *event.Codec) ([]string, error) {
	st, err := newStage(s, codec)
	if err != nil {
		return nil, err
	}
	if err := st.begin(); err != nil {
		return nil, err
	}
	for _, step := range s.Steps {
		if err := st.perform(step); err != nil {
			st.stopAll()
			return nil, err
		}
		st.w.settle()
	}
	st.stopAll()
	return st.compare()
}

func newStage(s Scenario, codec *event.Codec) (*stage, error) {
	clock, err := time.Parse(time.RFC3339Nano, s.Clock)
	if err != nil {
		return nil, fmt.Errorf("clock: %w", err)
	}
	var greatest int64
	for _, e := range s.Log {
		greatest = max(greatest, e.Actor.Lease)
	}
	w := newWorld(s.Calls)
	return &stage{
		s: s, codec: codec, clock: clock, w: w,
		director: &director{w: w, script: s.Director},
		log:      memstore.NewLogStore(), inbox: memstore.NewInbox(),
		lease:     newLease(w, clock, greatest),
		executors: map[string]*executor.Executor{},
		latest:    map[string]chan any{},
	}, nil
}

// eventOf is a starting entry as an event, its envelope filled by rule.
func (st *stage) eventOf(e Entry) (event.Event, error) {
	raw := map[string]any{
		"v": event.Format, "runId": RunID, "seq": e.Seq, "id": fmt.Sprintf("e%d", e.Seq),
		"at": st.s.Clock, "actor": e.Actor, "kind": e.Kind, "data": e.Data,
	}
	if e.Cause != 0 {
		raw["causationId"] = fmt.Sprintf("e%d", e.Cause)
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return event.Event{}, err
	}
	return st.codec.ParseEvent(b)
}

// begin appends the starting log, which must be one a node or an executor
// could have written.
func (st *stage) begin() error {
	s := state.New()
	for _, entry := range st.s.Log {
		e, err := st.eventOf(entry)
		if err != nil {
			return fmt.Errorf("start seq %d: %w", entry.Seq, err)
		}
		if err := transition.Validate(s, e); err != nil {
			return fmt.Errorf("start seq %d: %w", entry.Seq, err)
		}
		s.Apply(e)
		expected := entry.Seq - 1
		e.Seq = 0
		res, err := st.log.Append(context.Background(), port.AppendRequest{
			RunID: RunID, ExpectedSeq: &expected, Lease: entry.Actor.Lease, Events: []event.Event{e},
		})
		if err != nil {
			return err
		}
		if !res.OK {
			return fmt.Errorf("start seq %d: %s", entry.Seq, res.Error)
		}
	}
	return nil
}

// executor is the executor of a name, made on first use.
func (st *stage) executor(name string) (*executor.Executor, error) {
	if x, ok := st.executors[name]; ok {
		return x, nil
	}
	spec, ok := st.s.Executors[name]
	if !ok {
		return nil, fmt.Errorf("no executor %s", name)
	}
	own := st.director.of(spec.Hash)
	resolves := spec.Resolves == nil || *spec.Resolves
	ttl := defaultLeaseTTL
	if st.s.LeaseTTLMs > 0 {
		ttl = time.Duration(st.s.LeaseTTLMs) * time.Millisecond
	}
	var minted atomic.Int64
	opts := executor.Options{
		ExecutorID: name,
		Ports: executor.Ports{
			LogStore: st.log, Lease: st.lease, Inbox: st.inbox,
			Driven: st.w.ports(name, spec.Ports),
		},
		Directors: func(ref, _ string) executor.Director {
			if resolves && ref == own.Ref() {
				return own
			}
			return nil
		},
		Codec: st.codec,
		Clock: func() time.Time { return st.clock },
		IDs: func() string {
			return fmt.Sprintf("%s-%d", name, minted.Add(1))
		},
		LeaseTTL: ttl,
	}
	if spec.FailUnresolved {
		opts.FailUnresolved = func(string) bool { return true }
	}
	x := executor.New(opts)
	st.executors[name] = x
	return x, nil
}

func (st *stage) perform(step Step) error {
	switch {
	case step.Run != "":
		x, err := st.executor(step.Run)
		if err != nil {
			return err
		}
		done := make(chan any, 1)
		go func() {
			res, err := x.Run(context.Background(), RunID)
			done <- resultOf(res, err)
		}()
		st.runs = append(st.runs, done)
		st.latest[step.Run] = done
	case step.Push != nil:
		var in port.NewInput
		if err := json.Unmarshal(step.Push, &in); err != nil {
			return fmt.Errorf("push: %w", err)
		}
		res, err := st.inbox.Push(context.Background(), port.PushRequest{RunID: RunID, Input: in})
		if err != nil || !res.OK {
			st.w.problem("a push was refused")
		}
	case step.Answer != "":
		st.w.answer(step.Answer)
	case step.Expire:
		st.lease.expire()
	case step.Await != "":
		return st.await(st.latest[step.Await])
	case step.Stop != "":
		x, err := st.executor(step.Stop)
		if err != nil {
			return err
		}
		x.Stop()
	default:
		return errors.New("a step that does nothing")
	}
	return nil
}

// await waits for a run to return, and leaves its result to be read.
func (st *stage) await(done chan any) error {
	if done == nil {
		return errors.New("await of an executor that never ran")
	}
	select {
	case res := <-done:
		done <- res
		return nil
	case <-time.After(awaitTimeout):
		return errors.New("a run never returned")
	}
}

// stopAll stops every executor, each run then returning.
func (st *stage) stopAll() {
	var wg sync.WaitGroup
	for _, x := range st.executors {
		wg.Go(x.Stop)
	}
	wg.Wait()
}

// resultOf is what a run returned as a scenario writes it.
func resultOf(res executor.Result, err error) any {
	if err != nil {
		return "rejects"
	}
	out := map[string]any{"status": string(res.Status), "head": res.Head}
	if res.Refusal != nil {
		out["refusal"] = res.Refusal
	}
	return out
}

// compare names every way what the executor did differs from what the
// scenario expects.
func (st *stage) compare() ([]string, error) {
	ctx := context.Background()
	problems := slices.Clone(st.w.problems)
	if left := st.director.left(); left > 0 {
		problems = append(problems, fmt.Sprintf("%d decisions never asked for", left))
	}
	events, err := st.log.Read(ctx, port.ReadRequest{RunID: RunID})
	if err != nil {
		return nil, err
	}
	seqOf := map[string]int64{}
	for _, e := range events {
		seqOf[e.ID] = e.Seq
	}
	if len(seqOf) != len(events) {
		problems = append(problems, "an event id repeats")
	}
	var log []any
	for _, e := range events[len(st.s.Log):] {
		entry, wrong := st.entryOf(e, seqOf)
		problems = append(problems, wrong...)
		log = append(log, entry)
	}
	var results, expected []any
	for _, step := range st.s.Steps {
		if step.Run != "" {
			expected = append(expected, step.Result)
			results = append(results, <-st.runs[len(results)])
		}
	}
	queued, err := st.inbox.Pull(ctx, port.PullRequest{RunID: RunID, Max: 1000})
	if err != nil {
		return nil, err
	}
	inbox := make([]any, len(queued))
	for i, in := range queued {
		inbox[i] = in.Data.ID()
	}
	calls := st.calls()
	checks := []struct {
		what             string
		actual, expected []any
		given            bool
	}{
		{"run", results, expected, true},
		{"event", log, st.s.Expect.Log, true},
		{"call", calls, st.s.Expect.Calls, st.s.Expect.Calls != nil},
		{"release", st.w.releases, st.s.Expect.Releases, st.s.Expect.Releases != nil},
		{"queued input", inbox, st.s.Expect.Inbox, st.s.Expect.Inbox != nil},
	}
	for _, c := range checks {
		actual, err := asJSON(c.actual)
		if err != nil {
			return nil, err
		}
		list, _ := actual.([]any)
		if p := first(c.what, list, c.expected); c.given && p != "" {
			problems = append(problems, p)
		}
	}
	return problems, nil
}

// entryOf is an appended event as a scenario writes it, once the fields
// filled by rule are checked.
func (st *stage) entryOf(e event.Event, seqOf map[string]int64) (any, []string) {
	var problems []string
	where := fmt.Sprintf("seq %d", e.Seq)
	if e.V != event.Format {
		problems = append(problems, fmt.Sprintf("%s: v %d", where, e.V))
	}
	if e.RunID != RunID {
		problems = append(problems, fmt.Sprintf("%s: run %s", where, e.RunID))
	}
	if e.At != st.s.Clock {
		problems = append(problems, fmt.Sprintf("%s: at %s, not the clock's", where, e.At))
	}
	entry := map[string]any{"seq": e.Seq, "kind": e.Kind, "actor": e.Actor, "data": e.Data}
	if e.CausationID != "" {
		cause, ok := seqOf[e.CausationID]
		if !ok {
			problems = append(problems, fmt.Sprintf("%s: causationId %s names no event", where, e.CausationID))
		}
		entry["cause"] = cause
	}
	return entry, problems
}

// calls are the calls made, in the order made, each as its expected
// entry names its fields (every field past the last expected).
func (st *stage) calls() []any {
	out := make([]any, len(st.w.calls))
	for i, c := range st.w.calls {
		record := c.record()
		if i < len(st.s.Expect.Calls) {
			expected, _ := st.s.Expect.Calls[i].(map[string]any)
			named := map[string]any{}
			for key := range expected {
				named[key] = record[key]
			}
			record = named
		}
		out[i] = record
	}
	return out
}
