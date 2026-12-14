package executor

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
	"intx/port"
	"intx/state"
	"intx/transition"
)

const (
	pullMax   = 32
	pullWait  = 30 * time.Second
	pullRetry = time.Second
)

// errLost ends a run that lost its lease, or whose append the store
// refused.
var errLost = errors.New("lease lost")

// runner is one Run of one run: it owns the run's state and is the only
// goroutine that appends; calls report back through settled.
type runner struct {
	x     *Executor
	runID string
	halt  context.CancelCauseFunc
	lease int64
	// director is nil for a run nothing here resolves: one that has ended,
	// whose late outcomes are only recorded, or one FailUnresolved fails.
	director Director
	events   []event.Event
	st       *state.Run
	lost     atomic.Bool // the store said the lease is another's: nothing to release
	owed     bool        // the store owes the run an append: release unfinished

	// stopCalls aborts every call; abortCalls every call but a sidecar's
	// stop, which only a halt aborts (§3.1).
	callCtx, stopCtx      context.Context
	abortCalls, stopCalls context.CancelFunc
	calling               sync.WaitGroup
	pending               map[string]bool // intent ids called and not yet recorded
	settled               *outcomes
}

func (r *runner) run(ctx context.Context) (Result, error) {
	if err := r.read(ctx); err != nil {
		var unsupported *event.UnsupportedFormat
		if errors.As(err, &unsupported) {
			f := unsupported.Failure()
			return Result{Status: Refused, Refusal: &f}, nil
		}
		return Result{}, err
	}
	if r.st.Head == 0 {
		return Result{Status: Idle}, nil
	}
	if !r.resolveDirector() {
		return Result{Status: Unresolved, Head: r.st.Head}, nil
	}
	acquired, err := r.x.opts.Ports.Lease.Acquire(ctx, port.AcquireRequest{
		RunID: r.runID, ExecutorID: r.x.opts.ExecutorID, TTLMs: r.x.opts.LeaseTTL.Milliseconds(),
	})
	if err != nil {
		return Result{}, err
	}
	if !acquired.OK {
		return Result{Status: Busy, Head: r.st.Head}, nil
	}
	r.lease = acquired.Lease
	go r.renew(ctx)
	r.stopCtx, r.stopCalls = context.WithCancel(ctx)
	r.callCtx, r.abortCalls = context.WithCancel(r.stopCtx)
	r.pending, r.settled = map[string]bool{}, newOutcomes()
	status, err := r.drive(ctx)
	r.stopCalls()
	r.calling.Wait()
	r.release(ctx, status)
	return Result{Status: status, Head: r.st.Head}, err
}

func (r *runner) read(ctx context.Context) error {
	from := int64(len(r.events)) + 1
	events, err := r.x.opts.Ports.LogStore.Read(ctx, port.ReadRequest{RunID: r.runID, FromSeq: from})
	if err != nil {
		return err
	}
	r.events = append(r.events, events...)
	r.st = state.Fold(r.st, events)
	return nil
}

// resolveDirector resolves the run's ref and the hash it is under (§8.3),
// and says whether this executor takes the run on.
func (r *runner) resolveDirector() bool {
	s := r.st.Status
	hash := s.StartHash
	if s.DirectorHash != nil {
		hash = *s.DirectorHash
	}
	r.director = r.x.opts.Directors(s.DirectorRef, hash)
	fails := r.x.opts.FailUnresolved != nil && r.x.opts.FailUnresolved(s.DirectorRef)
	return r.director != nil || fails || r.st.Ended()
}

func (r *runner) renew(ctx context.Context) {
	t := time.NewTicker(r.x.opts.LeaseTTL / 2)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			res, err := r.x.opts.Ports.Lease.Renew(ctx, port.RenewRequest{
				RunID: r.runID, Lease: r.lease, TTLMs: r.x.opts.LeaseTTL.Milliseconds(),
			})
			if ctx.Err() != nil {
				return
			}
			if err == nil && !res.OK {
				r.lost.Store(true)
			}
			if err != nil || !res.OK {
				r.halt(errLost)
				return
			}
		}
	}
}

// release lets the lease go: clean when the run came to rest owing
// nothing, unfinished otherwise, and not at all once the store has said it
// is another's.
func (r *runner) release(ctx context.Context, status Status) {
	if r.lost.Load() {
		return
	}
	clean := (status == Done || status == Idle) && !r.owed
	_ = r.x.opts.Ports.Lease.Release(context.WithoutCancel(ctx), port.ReleaseRequest{
		RunID: r.runID, Lease: r.lease, Unfinished: !clean,
	})
}

// drive fences, opens, recovers and then takes outcomes and inputs until
// the run is done or idle.
func (r *runner) drive(ctx context.Context) (Status, error) {
	status, err := r.cycle(ctx)
	switch {
	case errors.Is(err, errLost), ctx.Err() != nil:
		return Lost, nil
	}
	return status, err
}

func (r *runner) cycle(ctx context.Context) (Status, error) {
	if err := r.fence(ctx); err != nil {
		return "", err
	}
	// What a previous holder left in flight, before this cycle adds to it.
	left := slices.Clone(r.st.InFlight)
	if err := r.open(ctx); err != nil {
		return "", err
	}
	if err := r.recoverInFlight(ctx, left); err != nil {
		return "", err
	}
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if c, ok := r.settled.pop(); ok {
			if err := r.record(ctx, c); err != nil {
				return "", err
			}
			continue
		}
		waiting := len(r.pending) > 0
		// An ended run takes no input until its calls are recorded.
		if waiting && r.st.Ended() {
			select {
			case <-r.settled.ready():
			case <-ctx.Done():
			}
			continue
		}
		inputs, err := r.pull(ctx, waiting)
		if err != nil {
			return "", err
		}
		if len(inputs) > 0 {
			if err := r.take(ctx, inputs); err != nil {
				return "", err
			}
			continue
		}
		switch {
		case waiting:
		case r.st.Ended():
			return Done, nil
		default:
			return Idle, nil
		}
	}
}

func (r *runner) fence(ctx context.Context) error {
	res, err := r.x.opts.Ports.LogStore.Append(ctx, port.AppendRequest{RunID: r.runID, Lease: r.lease, Events: []event.Event{}})
	if err != nil {
		return err
	}
	if !res.OK {
		r.lost.Store(true)
		return errLost
	}
	return r.read(ctx)
}

// open decides started on a log that is only run.started, and fails a run
// nothing resolves when FailUnresolved says so (§5.1 steps 2 and 5).
func (r *runner) open(ctx context.Context) error {
	owed := r.st.Head == 1 || r.director == nil
	if !owed || r.st.Ended() {
		return nil
	}
	return r.decide(ctx, Started{At: r.st.Status.StartedAt}, nil)
}

// pull takes what the inbox holds. With calls in flight it waits for an
// input until one of them settles.
func (r *runner) pull(ctx context.Context, waiting bool) ([]port.NewInput, error) {
	req := port.PullRequest{RunID: r.runID, Max: pullMax}
	if !waiting {
		return r.x.opts.Ports.Inbox.Pull(ctx, req)
	}
	req.WaitMs = pullWait.Milliseconds()
	pullCtx, stop := context.WithCancel(ctx)
	defer stop()
	ready := r.settled.ready()
	go func() {
		select {
		case <-ready:
			stop()
		case <-pullCtx.Done():
		}
	}()
	inputs, err := r.x.opts.Ports.Inbox.Pull(pullCtx, req)
	switch {
	case err == nil, ctx.Err() != nil:
		return inputs, err
	case pullCtx.Err() != nil:
		return nil, nil
	}
	// A waiting pull that fails is retried after a pause; the calls are
	// still recorded as they settle.
	select {
	case <-time.After(pullRetry):
	case <-ready:
	case <-ctx.Done():
	}
	return nil, nil
}

// recoverInFlight gives every intent a previous holder left in flight an
// outcome (§3.5), one at a time in log order, each recorded and decided on
// before the next: called again when its op is idempotent, interrupted
// when not, and aborted uncalled once the run has ended, but a sidecar's
// stop.
func (r *runner) recoverInFlight(ctx context.Context, left []event.Event) error {
	for _, intent := range left {
		if err := ctx.Err(); err != nil {
			return err
		}
		k := event.Classify(intent.Kind)
		// A module op is not in PORT_OPS, so it is recovered as not idempotent.
		idempotent, _ := event.Idempotent(k.Port, k.Op)
		var result event.PortResult
		switch {
		case r.st.Ended() && !isStop(intent):
			result = event.Failed(port.Aborted())
		case idempotent:
			// An idempotent op reads nothing a later event changes, so the
			// state now hydrates it as the state at its intent would
			//.
			result = r.call(r.contextFor(intent), intent, r.st.Conversation, r.portContext(intent))()
		default:
			result = event.Failed(event.Failure{
				Code: "interrupted", Retryable: new(false),
				Message: fmt.Sprintf("%s was in flight when its executor stopped", intent.Kind),
			})
		}
		if err := r.record(ctx, settledCall{intent, result}); err != nil {
			return err
		}
	}
	return nil
}

// take appends each input that leaves a record, as itself and decided on
// or as input.refused, one batch each, and acks them all. A redelivery of
// an input the log holds and a timer's firing the run no longer waits on
// leave none (§3.2).
func (r *runner) take(ctx context.Context, inputs []port.NewInput) error {
	acks := make([]string, 0, len(inputs))
	for _, in := range inputs {
		id := in.Data.ID()
		acks = append(acks, id)
		if r.st.InputIDs[id] || r.staleFiring(in.Data) {
			continue
		}
		e, refused := r.admit(r.newEvent(in.Data, ""))
		if refused != nil {
			if err := r.commit(ctx, r.batchOf(r.newEvent(*refused, ""))); err != nil {
				return err
			}
			continue
		}
		if err := r.decide(ctx, Input{Event: withoutSigs(e)}, &e); err != nil {
			return err
		}
	}
	return r.x.opts.Ports.Inbox.Ack(ctx, port.AckRequest{RunID: r.runID, InputIDs: acks})
}

// admit is e as the log holds it, or the input.refused that takes its
// place, from the first check it fails, in §3.6's order: the run has
// ended, an input.refused pushed (only an executor writes one), a module
// input of a module the run's director does not carry, the format and its
// size, then the transition rules.
func (r *runner) admit(e event.Event) (event.Event, *event.InputRefusedData) {
	refused := func(code, message string) (event.Event, *event.InputRefusedData) {
		return e, &event.InputRefusedData{InputID: e.Data.(event.Input).ID(), Of: e.Kind, Code: code, Message: message}
	}
	if r.st.Ended() {
		return refused("run-ended", fmt.Sprintf("run %s has ended", r.runID))
	}
	if e.Kind == event.KindInputRefused {
		return refused("invalid-request", "input.refused is the executor's record, never pushed")
	}
	// This executor carries no module's shapes, so a module input is
	// refused here or by its declaration (module-declared), never invalid-input.
	if m := event.Classify(e.Kind).Module; m != "" && !r.st.Declares(m) {
		return refused("unknown-module", fmt.Sprintf("%s: run %s's director carries no module %s", e.Kind, r.runID, m))
	}
	checked, err := r.x.opts.Codec.Check(e)
	if err != nil {
		return refused("invalid-request", err.Error())
	}
	if stored, err := json.Marshal(checked); err != nil || len(stored) > event.MaxEventBytes {
		return refused("too-large", fmt.Sprintf(
			"%s would be %d bytes as stored, over MAX_EVENT_BYTES (%d): give the node a blob store", e.Kind, len(stored), event.MaxEventBytes))
	}
	var refusal *transition.Refusal
	if !errors.As(transition.Validate(r.st, checked), &refusal) {
		return checked, nil
	}
	_, invalid := refused("invalid-transition", refusal.Message)
	invalid.Rule = refusal.Rule.ID
	return e, invalid
}

// staleFiring says whether d is a timer's firing the run no longer waits
// on: its timer is not held unfired, or the run has ended. The node queued
// it before the run let go of the timer.
func (r *runner) staleFiring(d event.Input) bool {
	timer, ok := d.(event.InputTimerData)
	return ok && (r.st.Ended() || !r.st.TimerHeld(timer.TimerID))
}

// withoutSigs is an input as a director is handed it (§3.6).
func withoutSigs(e event.Event) event.Event {
	switch d := e.Data.(type) {
	case event.InputMessageData:
		d.Sigs = nil
		e.Data = d
	case event.InputSignalData:
		d.Sigs = nil
		e.Data = d
	case event.InputCancelData:
		d.Sigs = nil
		e.Data = d
	case event.InputAnswerData:
		d.Answer.Sigs = nil
		e.Data = d
	}
	return e
}

func (r *runner) newEvent(d event.Data, causation string) event.Event {
	return event.Event{
		V: event.Format, RunID: r.runID, Seq: r.st.Head + 1, ID: r.x.opts.IDs(), At: r.x.now(),
		CausationID: causation, Actor: event.Actor{ExecutorID: r.x.opts.ExecutorID, Lease: r.lease},
		Kind: d.Kind(), Data: d,
	}
}

// commit appends a batch at the run's head and then calls the intents it
// holds, in log order. A batch that ends the run aborts every call in
// flight but the stops of its sidecars.
func (r *runner) commit(ctx context.Context, b *batch) error {
	if b.err != nil {
		return b.err
	}
	if len(b.events) == 0 {
		return nil
	}
	head := r.st.Head
	wire := make([]event.Event, len(b.events))
	for i, e := range b.events {
		e.Seq = 0
		wire[i] = e
	}
	res, err := r.x.opts.Ports.LogStore.Append(ctx, port.AppendRequest{RunID: r.runID, ExpectedSeq: &head, Lease: r.lease, Events: wire})
	if err != nil {
		return err
	}
	if !res.OK {
		r.lost.Store(true)
		return errLost
	}
	r.owed = r.owed || res.Owed
	r.events = append(r.events, b.events...)
	r.st = b.state
	if r.st.Ended() {
		r.abortCalls()
	}
	for i, e := range b.events {
		if e.Class() == event.ClassIntent {
			r.dispatch(e, b.conversations[i])
		}
	}
	return nil
}
