package executor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strconv"
	"strings"
	"sync"

	"intx/event"
	"intx/jsonv"
	"intx/module"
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
	answer := r.call(r.contextFor(intent), intent, conv)
	go func() { r.settled.push(settledCall{intent, answer()}) }()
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

// call makes one intent's call on its port or its module's adapter,
// hydrated from the conversation as of the intent, and returns what waits
// for its result as the outcome records it. The call is made on the
// runner's goroutine, in the order the runner makes them; the wait reads
// nothing of the runner's state, so it may run on a goroutine of its own.
func (r *runner) call(ctx context.Context, intent event.Event, conv []state.Entry) func() event.PortResult {
	start, failed := r.portCall(intent, conv)
	if event.Classify(intent.Kind).Module != "" {
		start, failed = r.moduleCall(intent)
	}
	if failed == nil && ctx.Err() != nil {
		failed = new(event.Failed(port.Aborted()))
	}
	if failed != nil {
		return func() event.PortResult { return *failed }
	}
	answer, made := safely(func() (Answer, error) { return start(ctx), nil })
	return func() event.PortResult {
		out, err := Output{}, made
		if err == nil {
			out, err = safely(answer)
		}
		var recorded json.RawMessage
		if err == nil {
			recorded, err = r.putBytes(ctx, out)
		}
		var f event.Failure
		absent, isAbsent := errors.AsType[*port.BytesAbsent](err)
		switch {
		case errors.As(err, &f):
			return event.Failed(f)
		case isAbsent:
			return event.Failed(event.Failure{Code: "absent", Message: absent.Error()})
		case err != nil && ctx.Err() != nil:
			return event.Failed(event.Failure{Code: "aborted", Message: err.Error()})
		case err != nil:
			return *portError("%v", err)
		}
		return event.Succeeded(recorded)
	}
}

// portCall is a kernel intent's call, or its result when none is made.
func (r *runner) portCall(intent event.Event, conv []state.Entry) (func(context.Context) Answer, *event.PortResult) {
	k, d := event.Classify(intent.Kind), intent.Data.(event.IntentData)
	op := k.Port + "." + k.Op
	input, failure := Hydrate(op, d.Input, conv, r.x.envelopes.envelope)
	if failure != nil {
		return nil, new(event.Failed(*failure))
	}
	p, ok := r.x.opts.Ports.Driven[k.Port]
	switch {
	case !ok && op == "tools.list":
		return nil, new(event.Succeeded(json.RawMessage(`{"tools":[]}`)))
	case !ok:
		return nil, portError("no adapter for %s", k.Port)
	}
	pc := r.contextOf(d.IntentID)
	return func(ctx context.Context) Answer {
		answer := p.Call(ctx, k.Op, input, pc)
		return func() (Output, error) {
			out, err := answer()
			if err == nil {
				out.JSON = r.x.envelopes.keep(op, out.JSON)
			}
			return out, err
		}
	}, nil
}

// moduleCall is a module intent's call, its output checked against the
// op's shape, or its result when none is made.
func (r *runner) moduleCall(intent event.Event) (func(context.Context) Answer, *event.PortResult) {
	d, named := intent.Data.(event.IntentData), strings.TrimPrefix(intent.Kind, "intent.")
	m, name, op, ok := module.OpOf(r.modules, intent.Kind)
	if !ok || r.x.opts.Ports.Modules[m.Name][name] == nil {
		return nil, portError("no adapter for %s", named)
	}
	call, pc := r.x.opts.Ports.Modules[m.Name][name], r.contextOf(d.IntentID)
	if pc.Key = d.Key; pc.Key == "" {
		pc.Key = r.runID + "/" + d.IntentID
	}
	return func(ctx context.Context) Answer {
		answer := call(ctx, d.Input, pc)
		return func() (Output, error) {
			out, err := answer()
			if err == nil {
				if issues := op.Output.Check(out.JSON); len(issues) > 0 {
					err = unrecordable(named, strings.Join(issues, "; "))
				}
			}
			return out, err
		}
	}, nil
}

func (r *runner) contextOf(intentID string) port.Context {
	pc := ContextOf(r.st.Run, intentID)
	pc.Bytes = port.RunBytes{Blobs: r.x.opts.Ports.Blobs, RunID: r.runID}
	return pc
}

// putBytes is an output naming, in place of the bytes handed over with it,
// the blobs they are put in.
func (r *runner) putBytes(ctx context.Context, out Output) (json.RawMessage, error) {
	if len(out.Bytes) == 0 {
		return out.JSON, nil
	}
	if r.x.opts.Ports.Blobs == nil {
		return nil, event.Failure{Code: "port-error", Message: "the port answered bytes and this executor has no blob store"}
	}
	value, err := jsonv.Decode(out.JSON)
	if err != nil {
		return nil, err
	}
	for _, b := range out.Bytes {
		put, err := r.x.opts.Ports.Blobs.Put(ctx, port.PutBlobRequest{RunID: r.runID, Size: b.Size, Bytes: b.Source})
		if err != nil {
			return nil, err
		}
		descriptor, err := jsonv.Of(port.BlobDescriptor{Blob: put.Blob, MediaType: b.MediaType, Size: put.Size})
		if err != nil {
			return nil, err
		}
		if !name(value, b.At, descriptor.(map[string]any)) {
			return nil, fmt.Errorf("the output has no object at %s to name its bytes", b.At)
		}
	}
	return jsonv.Canonical(value), nil
}

// name writes a descriptor's fields into the object at a JSON Pointer of v.
func name(v any, at string, descriptor map[string]any) bool {
	for _, key := range strings.Split(at, "/")[1:] {
		switch of := v.(type) {
		case map[string]any:
			v = of[strings.NewReplacer("~1", "/", "~0", "~").Replace(key)]
		case []any:
			i, err := strconv.Atoi(key)
			if err != nil || i < 0 || i >= len(of) {
				return false
			}
			v = of[i]
		}
	}
	object, ok := v.(map[string]any)
	if ok {
		maps.Copy(object, descriptor)
	}
	return ok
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

func portError(format string, args ...any) *event.PortResult {
	return new(event.Failed(event.Failure{Code: "port-error", Message: fmt.Sprintf(format, args...)}))
}

func unrecordable(op, issues string) event.Failure {
	return event.Failure{Code: "invalid-output", Message: fmt.Sprintf("%s answered an output the protocol cannot record: %s", op, issues)}
}

// ContextOf names the run and intent a call serves; run.started fixes
// every field but the intent's id.
func ContextOf(s *state.Run, intentID string) port.Context {
	parent, _ := s.Parent()
	return port.Context{
		RunID: s.Status.RunID, IntentID: intentID, DirectorRef: s.Status.DirectorRef,
		Principal: s.Status.Principal, Labels: s.Status.Labels, ParentRunID: parent.ParentRunID,
	}
}

// record appends a settled call's outcome and, while the run is live,
// decides on it. An output the format cannot record is the call's failure.
func (r *runner) record(ctx context.Context, c settledCall) error {
	id := c.intent.Data.(event.IntentData).IntentID
	delete(r.pending, id)
	b := r.newBatch()
	outcome := func(result event.PortResult) event.Data { return event.NewOutcome(c.intent.Kind, id, result) }
	e, why := b.stage(draft{data: outcome(c.result), causation: c.intent.ID})
	switch {
	case why == nil:
	case why.code == "invalid-transition":
		return fmt.Errorf("the outcome of %s was refused: %s", id, why.message)
	default:
		f := unrecordable(strings.TrimPrefix(c.intent.Kind, "intent."), strings.ReplaceAll(why.message, "data.result.output.", ""))
		if why.code != "" {
			f = why.failure("")
		}
		e = b.must(outcome(event.Failed(f)), c.intent.ID)
	}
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

// Redact is op's output as the log may hold it, and the sealed envelope it
// must not, nil for an output that holds none.
func Redact(op string, out json.RawMessage) (json.RawMessage, *port.Sealed) {
	var sealed port.Sealed
	if op != "secrets.seal" || json.Unmarshal(out, &sealed) != nil {
		return out, nil
	}
	redacted, _ := json.Marshal(port.Sealed{EnvelopeHash: sealed.EnvelopeHash})
	return redacted, &sealed
}

// keep answers op's output as recorded: it remembers a seal's envelope,
// and forgets one once it is delivered.
func (en *envelopes) keep(op string, out json.RawMessage) json.RawMessage {
	recorded, sealed := Redact(op, out)
	en.mu.Lock()
	defer en.mu.Unlock()
	if sealed != nil {
		en.byHash[sealed.EnvelopeHash] = sealed.Envelope
	}
	var delivered port.Sealed
	if op == "isolation.deliver" && json.Unmarshal(out, &delivered) == nil {
		delete(en.byHash, delivered.EnvelopeHash)
	}
	return recorded
}

func (en *envelopes) envelope(hash string) (string, bool) {
	en.mu.Lock()
	defer en.mu.Unlock()
	envelope, ok := en.byHash[hash]
	return envelope, ok
}
