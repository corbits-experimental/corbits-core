package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"intx/durable"
	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/module"
	"intx/transition"
)

// durables answers the rows of durable functions.
type durables struct{ codec *event.Codec }

var durableSubjects = []string{"durable.read", "durable.run", "durable.step-name"}

func (d durables) answer(subject string, given json.RawMessage) (answer any, ok bool, err error) {
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("panic: %v", v)
		}
	}()
	switch subject {
	case "durable.run":
		answer, err = d.run(given)
	case "durable.read":
		answer, err = d.read(given)
	case "durable.step-name":
		var of struct{ Name string }
		err = json.Unmarshal(given, &of)
		answer = map[string]string{"id": durable.StepID(of.Name)}
	default:
		return nil, false, nil
	}
	return answer, true, err
}

const durableRun, durableRef = "run-1", "durable-row"

// logged is a log under way whose events get the envelope a row's have.
type logged struct {
	codec *event.Codec
	clock time.Time
	// modules are all there are: one no longer declared has events in the log
	// all the same.
	modules []*module.Module
	state   *module.States
	events  []event.Event
}

// given is an event of a log a row gives, without its envelope but for what
// the row says of it.
type given struct {
	Kind        string
	Data        json.RawMessage
	CausationID string
	Blobs       []event.BlobEntry
}

func (d durables) newLog(clock string, modules []*module.Module) (*logged, error) {
	at, err := event.ParseTime(clock)
	return &logged{codec: d.codec, clock: at, modules: modules, state: module.Fold(modules, nil, nil)}, err
}

// after is data as the event after the log's last.
func (l *logged) after(data event.Data, cause string) event.Event {
	seq := l.state.Head + 1
	return event.Event{
		V: event.Format, RunID: durableRun, Seq: seq, ID: fmt.Sprintf("e%d", seq),
		At:          event.FormatTime(l.clock.Add(time.Duration(seq) * time.Second)),
		CausationID: cause, Actor: event.Actor{ExecutorID: "row", Lease: 1}, Kind: data.Kind(), Data: data,
	}
}

func (l *logged) add(e event.Event) {
	l.state.Apply(l.modules, e)
	l.events = append(l.events, e)
}

// begin adds the events a row gives, which are folded as they are.
func (l *logged) begin(events []given) error {
	for _, g := range events {
		data, err := event.DecodeData(g.Kind, g.Data)
		if err != nil {
			return err
		}
		e := l.after(data, g.CausationID)
		e.Blobs = g.Blobs
		l.add(e)
	}
	return nil
}

// append adds an event that the format takes and that is a legal transition.
func (l *logged) append(data event.Data, cause string) (event.Event, error) {
	if event.Classify(data.Kind()).Class == event.ClassIntent {
		cause = ""
	}
	e, err := l.codec.Check(l.after(data, cause))
	if err == nil {
		err = transition.Validate(l.state.Run, e)
	}
	if err != nil {
		return e, fmt.Errorf("%s: %w", data.Kind(), err)
	}
	l.add(e)
	return e, nil
}

// decide has the director decide on a cause, and writes what it says, as an
// executor does.
func (l *logged) decide(director *durable.Director, cause executor.Cause, id string) error {
	if current := l.state.Status.DirectorHash; current == nil || *current != director.Hash() {
		if _, err := l.append(event.DirectorResolvedData{
			DirectorRef: durableRef, DirectorHash: director.Hash(), Modules: module.Refs(director.Modules()),
		}, id); err != nil {
			return err
		}
	}
	commands, err := director.DecideWith(l.state, cause)
	if err != nil {
		return err
	}
	for _, c := range commands {
		// Not an executor's whole check: a row calls payments:charge with what
		// that op's own shape refuses.
		if m, ok := c.(executor.Module); ok && event.Classify(m.Kind).Module == durable.Name {
			if why := module.CheckCommand(director.Modules(), m.Kind, m.Data); why != "" {
				return errors.New(why)
			}
		}
		data, err := executor.EventData(c, func() string { return "unnamed" })
		if err != nil {
			return err
		}
		if _, err := l.append(data, id); err != nil {
			return err
		}
	}
	return nil
}

// code is what a deployment brings: a program, and the modules and directors
// it carries, nil for those it says nothing of.
type code struct {
	Program   block
	Modules   []string
	Directors []string
}

// director is the code under a hash; what it does not say of its own is as
// the row gave it.
func (c code) director(hash string, row code) *durable.Director {
	if c.Modules == nil {
		c.Modules = row.Modules
	}
	if c.Directors == nil {
		c.Directors = row.Directors
	}
	d := durable.New(durableRef, hash, c.Program.function, fixture.Carried(c.Modules)...)
	if c.Directors == nil {
		return d
	}
	children := make([]executor.Director, len(c.Directors))
	for i, ref := range c.Directors {
		children[i] = durable.New(ref, hash, block(nil).function)
	}
	return d.Starting(children...)
}

type fed struct {
	Deploy *struct {
		Hash string
		code
	}
	Input *struct {
		Kind string
		Data json.RawMessage
	}
	Outcome *struct {
		IntentID string
		Result   event.PortResult
	}
}

func (d durables) run(raw json.RawMessage) (any, error) {
	var given struct {
		code
		Clock   string
		Payload json.RawMessage
		Log     []given
		Feed    []fed
	}
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	director := given.director("h1", given.code)
	l, err := d.newLog(given.Clock, []*module.Module{durable.Module, fixture.Module("payments")})
	if err != nil {
		return nil, err
	}
	from := 2
	if given.Log != nil {
		from, err = len(given.Log), l.begin(given.Log)
	} else {
		err = l.start(director, given.Payload)
	}
	if err != nil {
		return nil, err
	}
	for _, f := range given.Feed {
		if f.Deploy != nil {
			director = f.Deploy.director(f.Deploy.Hash, given.code)
		} else if err := l.feed(director, f); err != nil {
			return nil, err
		}
	}
	reading, err := readingOf(l.events)
	if err != nil {
		return nil, err
	}
	shown := []map[string]any{}
	for _, e := range l.events[from:] {
		shown = append(shown, show(e))
	}
	return map[string]any{"log": shown, "read": reading}, nil
}

// start begins a run and has its first decision made.
func (l *logged) start(director *durable.Director, payload json.RawMessage) error {
	start, err := l.append(event.RunStartedData{DirectorRef: durableRef, Trigger: event.Trigger{Type: "manual", Payload: payload}}, "")
	if err != nil {
		return err
	}
	return l.decide(director, executor.Started{At: start.At}, start.ID)
}

// feed appends an input or an outcome and has it decided on, unless the log
// holds the input or the run has ended. An input that cannot follow the log
// is recorded refused in its place, as an executor records it.
func (l *logged) feed(director *durable.Director, f fed) error {
	if f.Outcome != nil {
		intent, ok := l.state.Intent(f.Outcome.IntentID)
		if !ok {
			return fmt.Errorf("no intent %s in flight", f.Outcome.IntentID)
		}
		e, err := l.append(event.NewOutcome(intent.Kind, f.Outcome.IntentID, f.Outcome.Result), intent.ID)
		if err != nil || l.state.Ended() {
			return err
		}
		return l.decide(director, executor.Outcome{Event: e, Intent: intent}, e.ID)
	}
	in, err := event.DecodeInput(f.Input.Kind, f.Input.Data)
	if err != nil {
		return err
	}
	if l.state.InputIDs[in.ID()] {
		return nil
	}
	if failure := module.CheckInput(l.modules, f.Input.Kind, dataOf(in)); failure != nil {
		return failure
	}
	e, err := l.append(in, "")
	if refusal, ok := errors.AsType[*transition.Refusal](err); ok {
		_, err = l.append(event.InputRefusedData{
			InputID: in.ID(), Of: in.Kind(), Code: "invalid-transition", Rule: refusal.Rule.ID, Message: refusal.Message,
		}, "")
		return err
	}
	if err != nil {
		return err
	}
	if err := l.decide(director, executor.Input{Event: e}, e.ID); err != nil {
		return err
	}
	if e.Kind == event.KindInputCancel {
		_, err = l.append(event.RunCancelledData{}, e.ID)
	}
	return err
}

func dataOf(in event.Input) json.RawMessage {
	if m, ok := in.(event.ModuleInputData); ok {
		return m.Data
	}
	return nil
}

// show is an event as a row's answer has it: without its envelope, the
// inline JSON of its refs as values.
func show(e event.Event) map[string]any {
	raw, _ := json.Marshal(e.Data)
	var data map[string]json.RawMessage
	_ = json.Unmarshal(raw, &data)
	if event.Classify(e.Kind).Module == "" {
		unfold(data, "input")
		unfold(data, "output")
		var end map[string]json.RawMessage
		if json.Unmarshal(data["end"], &end) == nil {
			unfold(end, "output")
			data["end"], _ = json.Marshal(end)
		}
	}
	out := map[string]any{"kind": e.Kind, "data": data}
	if e.CausationID != "" {
		out["causationId"] = e.CausationID
	}
	return out
}

func unfold(data map[string]json.RawMessage, key string) {
	var ref event.Ref
	if json.Unmarshal(data[key], &ref) != nil {
		return
	}
	if value, ok := strings.CutPrefix(ref.Ref, "json:"); ok {
		data[key], _ = json.Marshal(map[string]json.RawMessage{"json": json.RawMessage(value)})
	}
}

// read answers for a log whose events a row gives without the envelope.
func (d durables) read(raw json.RawMessage) (any, error) {
	var given struct {
		Clock string
		Log   []given
	}
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	l, err := d.newLog(given.Clock, nil)
	if err != nil {
		return nil, err
	}
	if err := l.begin(given.Log); err != nil {
		return nil, err
	}
	return readingOf(l.events)
}

// readingOf is what a reader says of a log, or that it can say nothing.
func readingOf(log []event.Event) (any, error) {
	reading, err := durable.Read(log)
	if refusal, ok := errors.AsType[event.Failure](err); ok {
		return map[string]any{"refused": map[string]string{"code": refusal.Code}}, nil
	}
	if errors.Is(err, durable.ErrUnread) {
		return map[string]bool{"unread": true}, nil
	}
	return reading, err
}
