// Package executor drives a Director over the ports: it
// holds a run's lease, appends each cause with the decisions and intents
// decided on it as one batch, calls the driven ports and records their
// outcomes, and recovers what a previous holder left in flight.
package executor

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"sync"
	"time"

	"intx/event"
)

// Status is how far one Run took a run.
type Status string

const (
	Done       Status = "done"
	Idle       Status = "idle"
	Busy       Status = "busy"
	Lost       Status = "lost"
	Unresolved Status = "unresolved"
	Refused    Status = "refused"
)

// Result is what Run returns.
type Result struct {
	Status  Status
	Head    int64
	Refusal *event.Failure
}

// Options configure an executor.
type Options struct {
	ExecutorID string
	Ports      Ports
	Directors  Directors
	// FailUnresolved, set only by a node no other executor serves, says of
	// a run's ref that no version of it is held anywhere: the run is then
	// failed director-not-found instead of left unresolved (§5.1 step 2).
	FailUnresolved func(ref string) bool
	Codec          *event.Codec
	Clock          func() time.Time // stamps at; time.Now unless given
	IDs            func() string    // mints event and intent ids; random UUIDs unless given
	LeaseTTL       time.Duration    // 30 s unless given
}

// ErrStopped is returned by Run once Stop was called.
var ErrStopped = errors.New("executor stopped")

// Executor drives runs; one Executor may drive several runs at once.
type Executor struct {
	opts Options

	mu      sync.Mutex
	stopped bool
	running map[*runner]struct{}
	wg      sync.WaitGroup
	// states is each run's state as this executor last left it, and leases
	// each lease it may still hold: one whose release or renewal the store
	// did not confirm.
	states map[string]kept
	leases map[string]int64

	envelopes envelopes
}

// New builds an executor.
func New(opts Options) *Executor {
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.IDs == nil {
		opts.IDs = uuid
	}
	if opts.LeaseTTL == 0 {
		opts.LeaseTTL = 30 * time.Second
	}
	return &Executor{opts: opts, running: map[*runner]struct{}{}, states: map[string]kept{}, leases: map[string]int64{}, envelopes: envelopes{byHash: map[string]string{}}}
}

// Run takes one run as far as it can go now.
func (x *Executor) Run(ctx context.Context, runID string) (Result, error) {
	x.mu.Lock()
	if x.stopped {
		x.mu.Unlock()
		return Result{}, ErrStopped
	}
	ctx, halt := context.WithCancelCause(ctx)
	r := &runner{x: x, runID: runID, halt: halt}
	x.running[r] = struct{}{}
	x.wg.Add(1)
	x.mu.Unlock()
	defer func() {
		x.mu.Lock()
		delete(x.running, r)
		x.mu.Unlock()
		halt(nil)
		x.wg.Done()
	}()
	return r.run(ctx)
}

// Stop halts every run in progress, which return lost with their calls
// aborted, and returns once they have.
func (x *Executor) Stop() {
	x.mu.Lock()
	x.stopped = true
	for r := range x.running {
		r.halt(ErrStopped)
	}
	x.mu.Unlock()
	x.wg.Wait()
}

func (x *Executor) now() string {
	return event.FormatTime(x.opts.Clock())
}

func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}
