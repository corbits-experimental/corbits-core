package scenario

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync/atomic"
	"testing/synctest"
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
	s         World
	codec     *event.Codec
	clock     time.Time
	w         *world
	director  *director
	log       *memstore.LogStore
	inbox     *memstore.Inbox
	lease     *lease
	blobs     port.Blobs
	executors map[string]*executor.Executor
	runs      []chan any          // each run's result, in step order
	latest    map[string]chan any // each executor's last run
}

// Play performs a scenario on this spike's executor and answers what it
// did. It must be called in a synctest bubble (testing/synctest), so it
// can tell when the executor rests, and so a lease renewal waits on the
// bubble's clock. An error is a scenario that is itself broken.
func Play(ctx context.Context, raw json.RawMessage, codec *event.Codec) (*Seen, error) {
	var s World
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&s); err != nil {
		return nil, err
	}
	st, err := newStage(ctx, s, codec)
	if err == nil {
		err = st.begin(ctx)
	}
	if err != nil {
		return nil, err
	}
	for _, step := range s.Steps {
		if err = st.perform(ctx, step); err != nil {
			break
		}
		st.w.settle()
	}
	for _, x := range st.executors {
		x.Stop()
	}
	synctest.Wait()
	close(st.w.closed)
	if err != nil {
		return nil, err
	}
	return st.seen(ctx)
}

func newStage(ctx context.Context, s World, codec *event.Codec) (*stage, error) {
	clock, err := event.ParseTime(s.Clock)
	if err != nil {
		return nil, fmt.Errorf("clock: %w", err)
	}
	var greatest int64
	for _, e := range s.Log {
		greatest = max(greatest, e.Actor.Lease)
	}
	w := newWorld(s.Calls)
	st := &stage{
		s: s, codec: codec, clock: clock, w: w,
		director:  &director{w: w, script: s.Director},
		log:       memstore.NewLogStore(),
		inbox:     memstore.NewInbox(func() time.Time { return clock }),
		lease:     &lease{w: w, clock: clock, last: greatest, by: map[int64]string{}},
		executors: map[string]*executor.Executor{},
		latest:    map[string]chan any{},
	}
	if s.Blobs == nil {
		return st, nil
	}
	held := memstore.NewBlobs()
	for name, text := range *s.Blobs {
		stored, err := hex.DecodeString(text)
		if err != nil {
			return nil, err
		}
		put, err := held.Put(ctx, port.PutBlobRequest{RunID: RunID, Bytes: bytes.NewReader(stored), Stored: true})
		if err != nil {
			return nil, err
		}
		if put.Blob != name {
			return nil, fmt.Errorf("blob %s is named %s", name, put.Blob)
		}
	}
	st.blobs = blobs{held, w}
	return st, nil
}

// eventOf is a starting entry as an event, its envelope filled by rule.
func (st *stage) eventOf(e Entry) (event.Event, error) {
	raw := map[string]any{
		"v": event.Format, "runId": RunID, "seq": e.Seq, "id": fmt.Sprintf("e%d", e.Seq),
		"at": st.s.Clock, "actor": e.Actor, "kind": e.Kind, "data": e.Data,
	}
	if e.At != "" {
		raw["at"] = e.At
	}
	if e.Cause != 0 {
		raw["causationId"] = fmt.Sprintf("e%d", e.Cause)
	}
	if e.Blobs != nil {
		raw["blobs"] = e.Blobs
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return event.Event{}, err
	}
	return st.codec.ParseEvent(b)
}

// begin appends the starting log, which must be one a node or an executor
// could have written.
func (st *stage) begin(ctx context.Context) error {
	s, log := state.New(), st.logStore()
	var events []event.Event
	for _, entry := range st.s.Log {
		e, err := st.eventOf(entry)
		if err == nil {
			err = transition.Validate(s, e)
		}
		if err != nil {
			return fmt.Errorf("start seq %d: %w [scenario.start.broken]", entry.Seq, err)
		}
		s.Apply(e)
		events = append(events, e)
	}
	for _, e := range events {
		before := e.Seq - 1
		e.Seq = 0
		res, err := log.Append(ctx, port.AppendRequest{RunID: RunID, ExpectedSeq: &before, Lease: e.Actor.Lease, Events: []event.Event{e}})
		if err != nil {
			return err
		}
		if !res.OK {
			return fmt.Errorf("start seq %d: %s [scenario.start.refused]", before+1, res.Error)
		}
	}
	st.w.ledger.starting = false
	return nil
}

func (st *stage) logStore() logStore {
	formats := map[int64]int{}
	for _, e := range st.s.Log {
		formats[e.Seq] = e.V
	}
	return logStore{st.log, st.w, formats}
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
			LogStore: st.logStore(), Lease: st.lease, Inbox: inbox{st.inbox, st.w}, Blobs: st.blobs,
			Driven: st.w.ports(name, spec.Ports), Modules: st.w.adapters(name, spec.Adapters),
		},
		Directors: func(ref, hash string) executor.Director {
			st.w.locked(func() { st.w.ledger.resolving(name, hash) })
			switch {
			case !resolves || ref != own.Ref():
				return nil
			case slices.Contains(spec.Previous, hash):
				return st.director.of(hash)
			}
			return own
		},
		Codec:    st.codec,
		Clock:    func() time.Time { return st.clock },
		IDs:      func() string { return fmt.Sprintf("%s-%d", name, minted.Add(1)) },
		LeaseTTL: ttl,
	}
	if spec.FailUnresolved {
		opts.FailUnresolved = func(string) bool { return true }
	}
	x := executor.New(opts)
	st.executors[name] = x
	return x, nil
}

func (st *stage) perform(ctx context.Context, step Step) error {
	switch {
	case step.Run != "":
		x, err := st.executor(step.Run)
		if err != nil {
			return err
		}
		done := make(chan any, 1)
		go func() {
			res, err := x.Run(ctx, RunID)
			done <- resultOf(res, err)
		}()
		st.runs = append(st.runs, done)
		st.latest[step.Run] = done
	case step.Push != nil:
		return st.push(ctx, step.Push)
	case step.Answer != "":
		st.w.answer(step.Answer)
	case step.Expire:
		st.lease.expire()
	case step.Fault != nil:
		st.w.locked(func() {
			for op, mode := range step.Fault {
				st.w.faults[op] = mode
			}
		})
	case step.Wait != 0:
		time.Sleep(time.Duration(step.Wait) * time.Millisecond)
	case step.Await != "":
		return st.await(st.latest[step.Await])
	case step.Stop != "":
		x, err := st.executor(step.Stop)
		if err != nil {
			return err
		}
		stopped := make(chan any, 1)
		go func() {
			x.Stop()
			stopped <- nil
		}()
		return st.await(stopped)
	default:
		return errors.New("a step that does nothing")
	}
	return nil
}

func (st *stage) push(ctx context.Context, raw json.RawMessage) error {
	var in port.NewInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return fmt.Errorf("push: %w", err)
	}
	st.w.locked(func() { st.w.ledger.pushed[in.Data.ID()] = in.Data })
	if res, err := st.inbox.Push(ctx, port.PushRequest{RunID: RunID, Input: in}); err != nil || !res.OK {
		st.w.problem("a push was refused [scenario.step.push]")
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
		return errors.New("a run never returned [scenario.step.await.bounded]")
	}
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

// seen is what the executors did, once every one has stopped.
func (st *stage) seen(ctx context.Context) (*Seen, error) {
	if left := len(st.s.Director.Decisions) - st.director.taken; left > 0 {
		st.w.problem("%d decisions never asked for [scenario.decision.never-taken]", left)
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
		st.w.problem("an event id repeats [scenario.compare.envelope]")
	}
	out := &Seen{Results: []any{}, Log: []map[string]any{}, Calls: []map[string]any{}, Inbox: []string{}}
	for _, e := range events[len(st.s.Log):] {
		out.Log = append(out.Log, st.entryOf(e, seqOf))
	}
	for _, run := range st.runs {
		out.Results = append(out.Results, <-run)
	}
	queued, err := st.inbox.Pull(ctx, port.PullRequest{RunID: RunID, Max: 1000})
	if err != nil {
		return nil, err
	}
	for _, in := range queued {
		out.Inbox = append(out.Inbox, in.Data.ID())
	}
	calls := slices.Clone(st.w.calls)
	slices.SortStableFunc(calls, func(a, b *call) int { return int(st.w.seqOf(a) - st.w.seqOf(b)) })
	for _, c := range calls {
		out.Calls = append(out.Calls, map[string]any{
			"executor": c.executor, "port": c.port, "op": c.op, "intentId": c.intentID,
			"input": c.input, "context": c.context, "aborted": c.aborted,
		})
	}
	out.Releases, out.Order, out.Problems = st.w.releases, st.w.order, st.w.problems
	return out, nil
}

// entryOf is an appended event as a scenario writes it, once the fields
// filled by rule are checked.
func (st *stage) entryOf(e event.Event, seqOf map[string]int64) map[string]any {
	broken := func(format string, args ...any) {
		st.w.problem("seq %d: %s [scenario.compare.envelope]", e.Seq, fmt.Sprintf(format, args...))
	}
	if e.V != event.Format {
		broken("v %d", e.V)
	}
	if e.RunID != RunID {
		broken("run %s", e.RunID)
	}
	if e.At != st.s.Clock {
		broken("at %s, not the clock's", e.At)
	}
	entry := map[string]any{"seq": e.Seq, "kind": e.Kind, "actor": e.Actor, "data": e.Data}
	if e.CausationID != "" {
		cause, ok := seqOf[e.CausationID]
		if !ok {
			broken("causationId %s names no event", e.CausationID)
		}
		entry["cause"] = cause
	}
	if len(e.Blobs) > 0 {
		entry["blobs"] = e.Blobs
	}
	return entry
}
