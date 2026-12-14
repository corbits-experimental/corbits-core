package executor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"

	"intx/event"
	"intx/port"
	"intx/state"
)

type settledCall struct {
	intent event.Event
	result event.PortResult
}

// outcomes queues settled calls in the order they settle, for the runner
// to record one at a time.
type outcomes struct {
	mu      sync.Mutex
	settled []settledCall
	waiting chan struct{} // closed while settled holds a call
}

func newOutcomes() *outcomes { return &outcomes{waiting: make(chan struct{})} }

func (o *outcomes) push(c settledCall) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.settled = append(o.settled, c)
	if len(o.settled) == 1 {
		close(o.waiting)
	}
}

func (o *outcomes) pop() (settledCall, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.settled) == 0 {
		return settledCall{}, false
	}
	c := o.settled[0]
	o.settled = o.settled[1:]
	if len(o.settled) == 0 {
		o.waiting = make(chan struct{})
	}
	return c, true
}

// ready is closed once a call has settled and is not yet recorded.
func (o *outcomes) ready() <-chan struct{} {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.waiting
}

// dispatch makes the call of an intent just appended and waits for its
// answer on a goroutine of its own; its outcome is recorded as it settles.
func (r *runner) dispatch(intent event.Event, conv []state.Entry) {
	r.pending[intent.Data.(event.IntentData).IntentID] = true
	answer := r.call(r.contextFor(intent), intent, conv, r.portContext(intent))
	r.calling.Go(func() {
		r.settled.push(settledCall{intent, answer()})
	})
}

// contextFor is what aborts a call: the run's end, or for a sidecar's stop,
// which the end asks for, only a halt.
func (r *runner) contextFor(intent event.Event) context.Context {
	if isStop(intent) {
		return r.stopCtx
	}
	return r.callCtx
}

func isStop(intent event.Event) bool { return intent.Kind == event.IntentKind("isolation", "stop") }

// call makes one intent's call on its port, hydrated from the
// conversation as of the intent, and returns what waits for its result as
// the outcome records it. The call is made on the runner's goroutine, in
// the order the runner makes them; the wait reads nothing of the runner's
// state, so it may run on a goroutine of its own.
func (r *runner) call(ctx context.Context, intent event.Event, conv []state.Entry, pc port.Context) func() event.PortResult {
	k := event.Classify(intent.Kind)
	d := intent.Data.(event.IntentData)
	name, op := k.Port, k.Port+"."+k.Op
	if k.Module != "" {
		name, op = k.Module, k.Module+":"+k.Op
	}
	settled := func(result event.PortResult) func() event.PortResult {
		return func() event.PortResult { return result }
	}
	input, failure := r.x.hydrate(op, d.Input, conv)
	if failure != nil {
		return settled(event.Failed(*failure))
	}
	p, ok := r.x.opts.Ports.Driven[name]
	switch {
	case !ok && op == "tools.list":
		return settled(event.Succeeded(json.RawMessage(`{"tools":[]}`)))
	case !ok:
		return settled(portError("no %s port was given to serve %s", name, op))
	case ctx.Err() != nil:
		return settled(event.Failed(port.Aborted()))
	}
	answer, made := safely(func() (Answer, error) { return p.Call(ctx, k.Op, input, pc), nil })
	return func() event.PortResult {
		out, err := json.RawMessage(nil), made
		if made == nil {
			out, err = safely(answer)
		}
		var f event.Failure
		switch {
		case errors.As(err, &f):
			return event.Failed(f)
		case err != nil && ctx.Err() != nil:
			return event.Failed(event.Failure{Code: "aborted", Message: err.Error()})
		case err != nil:
			return portError("%v", err)
		}
		return event.Succeeded(r.x.envelopes.keep(op, out))
	}
}

// safely runs f, turning a panic, Go's throw, into an error.
func safely[T any](f func() (T, error)) (out T, err error) {
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("%v", v)
		}
	}()
	return f()
}

func portError(format string, args ...any) event.PortResult {
	return event.Failed(event.Failure{Code: "port-error", Message: fmt.Sprintf(format, args...)})
}

// portContext names the run and intent a call serves; run.started fixes
// every field but the intent's id.
func (r *runner) portContext(intent event.Event) port.Context {
	s := r.st.Status
	return port.Context{
		RunID: r.runID, IntentID: intent.Data.(event.IntentData).IntentID,
		DirectorRef: s.DirectorRef, Principal: s.Principal, Labels: s.Labels,
	}
}

// record appends a settled call's outcome and, while the run is live,
// decides on it. An output the format cannot record is the call's failure.
func (r *runner) record(ctx context.Context, c settledCall) error {
	intent := c.intent.Data.(event.IntentData)
	delete(r.pending, intent.IntentID)
	e := r.newEvent(event.NewOutcome(c.intent.Kind, intent.IntentID, c.result), c.intent.ID)
	if checked, err := r.x.opts.Codec.Check(e); err == nil {
		e = checked
	} else {
		op := strings.TrimPrefix(c.intent.Kind, "intent.")
		issues := strings.ReplaceAll(err.Error(), "data.result.output.", "")
		e.Data = event.NewOutcome(c.intent.Kind, intent.IntentID, event.Failed(event.Failure{
			Code: "invalid-output", Message: fmt.Sprintf("%s answered an output the protocol cannot record: %s", op, issues),
		}))
	}
	b := r.batchOf(e)
	b.decide(Outcome{Event: e, Intent: c.intent}, e.ID)
	return r.commit(ctx, b)
}

// envelopes keeps the sealed envelopes the log never holds, by hash, for every run this executor drives. Losing them is
// recoverable: a deliver without its envelope is envelope-lost, and the
// director seals again.
type envelopes struct {
	mu     sync.Mutex
	byHash map[string]string
}

// keep takes what the log must not hold out of op's output: it remembers a
// seal's envelope and records only its hash, and forgets an envelope once
// it is delivered.
func (en *envelopes) keep(op string, out json.RawMessage) json.RawMessage {
	if op != "secrets.seal" && op != "isolation.deliver" {
		return out
	}
	var sealed port.Sealed
	if json.Unmarshal(out, &sealed) != nil {
		return out
	}
	en.mu.Lock()
	defer en.mu.Unlock()
	if op == "isolation.deliver" {
		delete(en.byHash, sealed.EnvelopeHash)
		return out
	}
	en.byHash[sealed.EnvelopeHash] = sealed.Envelope
	redacted, _ := json.Marshal(port.Sealed{EnvelopeHash: sealed.EnvelopeHash})
	return redacted
}

func (en *envelopes) envelope(hash string) (string, bool) {
	en.mu.Lock()
	defer en.mu.Unlock()
	envelope, ok := en.byHash[hash]
	return envelope, ok
}

// hydrate turns an intent's issued input into what its port receives
//: inference.complete is sent the conversation it names,
// isolation.deliver the envelope it names by hash, and every other op its
// input as issued.
func (x *Executor) hydrate(op string, issued json.RawMessage, conv []state.Entry) (json.RawMessage, *event.Failure) {
	var (
		input any
		err   error
	)
	switch op {
	case "inference.complete":
		input, err = hydrateInference(issued, conv)
	case "isolation.deliver":
		var in port.DeliverIssued
		if err = json.Unmarshal(issued, &in); err != nil {
			break
		}
		envelope, ok := x.envelopes.envelope(in.EnvelopeHash)
		if !ok {
			return nil, &event.Failure{Code: "envelope-lost", Retryable: new(true), Message: fmt.Sprintf(
				"isolation.deliver names envelope %s, which this executor does not hold: seal again", in.EnvelopeHash)}
		}
		input = port.DeliverInput{SidecarID: in.SidecarID, Name: in.Name, Envelope: envelope}
	default:
		return issued, nil
	}
	var raw json.RawMessage
	if err == nil {
		raw, err = json.Marshal(input)
	}
	if err != nil {
		return nil, &event.Failure{Code: "port-error", Message: fmt.Sprintf("%s: %v", op, err)}
	}
	return raw, nil
}

// hydrateInference sends the first Conversation entries of the run's
// conversation as of the intent, then the issued turns, with consecutive
// user turns sent as one whose tool_result blocks come first (§4.4).
func hydrateInference(issued json.RawMessage, conv []state.Entry) (port.InferenceInput, error) {
	var in port.InferenceIssued
	if err := json.Unmarshal(issued, &in); err != nil {
		return port.InferenceInput{}, err
	}
	n := 0
	if in.Conversation != nil {
		n = *in.Conversation
	}
	if n > len(conv) {
		return port.InferenceInput{}, fmt.Errorf("inference.complete names %d conversation entries, and the run holds %d", n, len(conv))
	}
	turns := make([]event.Turn, 0, n+len(in.Turns))
	for _, entry := range conv[:n] {
		turns = append(turns, entry.Turn)
	}
	return port.InferenceInput{Source: in.Source, Turns: mergeUserTurns(append(turns, in.Turns...)), Tools: in.Tools, Options: in.Options}, nil
}

func mergeUserTurns(turns []event.Turn) []event.Turn {
	out := make([]event.Turn, 0, len(turns))
	for _, t := range turns {
		last := len(out) - 1
		if last < 0 || t.Role != "user" || out[last].Role != "user" {
			out = append(out, t)
			continue
		}
		var results, rest []event.Block
		for _, b := range slices.Concat(out[last].Content, t.Content) {
			if b.Type() == "tool_result" {
				results = append(results, b)
			} else {
				rest = append(rest, b)
			}
		}
		out[last].Content = append(results, rest...)
	}
	return out
}
