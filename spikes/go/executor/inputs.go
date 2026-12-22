package executor

import (
	"context"
	"fmt"
	"time"

	"intx/event"
	"intx/jsonv"
	"intx/module"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// pulled is an input as the inbox holds it, which the log stores, and with
// its spilled values put back, which the director is handed.
type pulled struct{ input, filled port.NewInput }

// pull takes what the inbox holds. With calls in flight it waits for an
// input until one of them settles.
func (r *runner) pull(ctx context.Context, waiting bool) ([]pulled, error) {
	req := port.PullRequest{RunID: r.runID, Max: pullMax}
	if !waiting {
		return r.pullFilled(ctx, ctx, req)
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
	inputs, err := r.pullFilled(ctx, pullCtx, req)
	if err == nil || ctx.Err() != nil {
		return inputs, err
	}
	// A waiting pull that fails is retried after a pause; the calls are
	// still recorded as they settle.
	select {
	case <-time.After(pullRetry):
	case <-pullCtx.Done():
	}
	return nil, nil
}

func (r *runner) pullFilled(ctx, pullCtx context.Context, req port.PullRequest) ([]pulled, error) {
	inputs, err := r.x.opts.Ports.Inbox.Pull(pullCtx, req)
	if err != nil {
		return nil, err
	}
	out := make([]pulled, len(inputs))
	for i, in := range inputs {
		out[i] = pulled{in, in}
		if r.x.opts.Ports.Blobs == nil || len(in.Blobs) == 0 {
			continue
		}
		filled, _, err := payload.Fill(ctx, r.x.opts.Ports.Blobs, r.runID, []payload.Event{payload.OfInput(in)}, payload.Erased{})
		if err == nil {
			err = jsonv.Into(filled[0], &out[i].filled)
		}
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// take appends each input that leaves a record, as itself and decided on
// or as input.refused, one batch each, and acks them all. A redelivery of
// an input the log holds and a timer's firing the run no longer waits on
// leave none (§3.2).
func (r *runner) take(ctx context.Context, inputs []pulled) error {
	acks := make([]string, 0, len(inputs))
	for _, in := range inputs {
		id := in.input.Data.ID()
		if !Unrecorded(r.st.Run, in.input.Data) {
			b := r.newBatch()
			if e, ok := b.input(in); ok {
				b.decide(Input{Event: withoutSigs(e)}, e.ID)
			}
			if err := r.commit(ctx, b); err != nil {
				return err
			}
		}
		acks = append(acks, id)
	}
	return r.x.opts.Ports.Inbox.Ack(ctx, port.AckRequest{RunID: r.runID, InputIDs: acks})
}

// input stages an input, or the input.refused that takes its place, from
// the first check it fails, in §3.6's order: the run has ended, an
// input.refused pushed (only an executor writes one), a module's input the
// run's director does not take, the format and its size, then the
// transition rules. ok says it was taken as itself.
func (b *batch) input(in pulled) (e event.Event, ok bool) {
	why := b.inputProblem(in.filled)
	if why == nil {
		staged, rejected := b.stage(draft{data: in.filled.Data, stored: in.input.Data, blobs: in.input.Blobs})
		if rejected == nil {
			return staged, true
		}
		why = new(rejected.failure("invalid-request"))
	}
	b.must(event.InputRefusedData{
		InputID: in.input.Data.ID(), Of: in.input.Kind, Code: why.Code, Rule: why.Rule, Message: why.Message,
	}, "")
	return event.Event{}, false
}

func (b *batch) inputProblem(in port.NewInput) *event.Failure {
	if b.state.Ended() {
		return &event.Failure{Code: "run-ended", Message: fmt.Sprintf("run %s has ended", b.r.runID)}
	}
	if in.Kind == event.KindInputRefused {
		return &event.Failure{Code: "invalid-request", Message: "input.refused is the executor's record, never pushed"}
	}
	if event.Classify(in.Kind).Module == "" {
		return nil
	}
	slot, _ := payload.OfInput(in)["data"].(map[string]any)
	return module.CheckInput(b.r.modules, in.Kind, jsonv.Canonical(slot["data"]))
}

// Unrecorded says whether an input leaves no record in a run at s: the log
// holds its id, or it is the firing of a timer the run no longer waits on,
// which is held unfired no longer, or the run has ended. The node queued
// it before the run let go of the timer.
func Unrecorded(s *state.Run, d event.Input) bool {
	timer, ok := d.(event.InputTimerData)
	return s.InputIDs[d.ID()] || (ok && (s.Ended() || !s.TimerHeld(timer.TimerID)))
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
	case event.ModuleInputData:
		d.Sigs = nil
		e.Data = d
	}
	return e
}

// listed are the blobs an event names, those of the bytes in its payloads
// among them.
func listed(e event.Event) []event.BlobEntry {
	return payload.Entries(payload.Listing(payload.Of(e)))
}
