package executor

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"intx/event"
	"intx/module"
	"intx/port"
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
	lease *heldLease
	// director is nil for a run nothing here resolves: one that has ended,
	// whose late outcomes are only recorded, or one FailUnresolved fails.
	director Director
	modules  []*module.Module
	st       *module.States
	owed     bool // the store owes the run an append: release unfinished

	// stopCalls aborts every call; abortCalls every call but a sidecar's
	// stop, which only a halt aborts (§3.1).
	callCtx, stopCtx      context.Context
	abortCalls, stopCalls context.CancelFunc
	pending               map[string]bool // intent ids called and not yet recorded
	settled               *outcomes
}

func (r *runner) run(ctx context.Context) (Result, error) {
	if stopped, err := r.resolve(ctx); err != nil {
		return Result{}, err
	} else if stopped != nil {
		return *stopped, nil
	}
	lease, err := r.x.hold(ctx, r.runID, r.halt)
	if err != nil {
		return Result{}, err
	}
	if lease == nil {
		return Result{Status: Busy, Head: r.st.Head}, nil
	}
	r.lease = lease
	r.stopCtx, r.stopCalls = context.WithCancel(ctx)
	r.callCtx, r.abortCalls = context.WithCancel(r.stopCtx)
	r.pending, r.settled = map[string]bool{}, newOutcomes()

	refusal, err := r.fence(ctx)
	fenced := err == nil && refusal == nil
	var status Status
	switch {
	case refusal != nil:
		status = Refused
	case fenced:
		status, err = r.cycle(ctx)
	}
	if errors.Is(err, errLost) || (err != nil && ctx.Err() != nil) {
		status, err = Lost, nil
	}
	// A call that does not heed its abort is left to itself: its outcome is
	// the next holder's to record.
	r.stopCalls()
	r.lease.release(ctx, (status != Done && status != Idle) || r.owed)
	if fenced && !r.st.Ended() {
		r.x.keep(r.runID, kept{r.st, r.modules})
	} else {
		r.x.keep(r.runID, kept{})
	}
	if err != nil {
		return Result{}, err
	}
	return Result{Status: status, Head: r.st.Head, Refusal: refusal}, nil
}

// fence makes the lease the run's newest in the store, then reads what an
// earlier holder appended since the run was resolved.
func (r *runner) fence(ctx context.Context) (*event.Failure, error) {
	res, err := r.x.opts.Ports.LogStore.Append(ctx, port.AppendRequest{RunID: r.runID, Lease: r.lease.number, Events: []event.Event{}})
	if err != nil {
		return nil, err
	}
	if !res.OK {
		return nil, r.refused(ctx)
	}
	st, refusal, err := r.read(ctx, kept{r.st, r.modules})
	if err == nil && refusal == nil {
		r.st = st
	}
	return refusal, err
}

// refused is an append the store refused: another holds the run, unless
// this one was already halted.
func (r *runner) refused(ctx context.Context) error {
	if ctx.Err() == nil {
		r.lease.lose(gone)
	}
	return errLost
}

func (r *runner) cycle(ctx context.Context) (Status, error) {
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

// open decides started on a log that is only run.started, and fails a run
// nothing resolves when FailUnresolved says so (§5.1 steps 2 and 5).
func (r *runner) open(ctx context.Context) error {
	owed := r.st.Head == 1 || r.director == nil
	if !owed || r.st.Ended() {
		return nil
	}
	b := r.newBatch()
	b.decide(Started{At: r.st.Status.StartedAt}, r.st.Status.StartedID)
	return r.commit(ctx, b)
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
		idempotent, _ := event.Idempotent(k.Port, k.Op)
		if _, _, op, ok := module.OpOf(r.modules, intent.Kind); ok {
			idempotent = op.Idempotent
		}
		var result event.PortResult
		switch {
		case r.st.Ended() && !isStop(intent):
			result = event.Failed(port.Aborted())
		case idempotent:
			// An idempotent op reads nothing a later event changes, so the
			// state now hydrates it as the state at its intent would.
			result = r.call(r.contextFor(intent), intent, r.st.Conversation)()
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

func (r *runner) newEvent(d event.Data, causation string) event.Event {
	return event.Event{
		V: event.Format, RunID: r.runID, ID: r.x.opts.IDs(), At: r.x.now(),
		CausationID: causation, Actor: event.Actor{ExecutorID: r.x.opts.ExecutorID, Lease: r.lease.number},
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
	if len(b.staged) == 0 {
		return nil
	}
	if ctx.Err() != nil {
		return errLost
	}
	events := make([]event.Event, len(b.staged))
	for i, s := range b.staged {
		events[i] = s.stored
	}
	res, err := r.x.opts.Ports.LogStore.Append(ctx, port.AppendRequest{
		RunID: r.runID, ExpectedSeq: new(r.st.Head), Lease: r.lease.number, Events: events,
	})
	if err != nil {
		return err
	}
	if !res.OK {
		return r.refused(ctx)
	}
	r.owed = r.owed || res.Owed
	r.st = b.state
	if r.st.Ended() {
		r.abortCalls()
	}
	for _, s := range b.staged {
		if s.event.Class() == event.ClassIntent {
			r.dispatch(s.event, s.conversation)
		}
	}
	return nil
}
