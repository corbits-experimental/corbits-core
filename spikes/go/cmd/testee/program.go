package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"strings"
	"time"

	"intx/durable"
	"intx/event"
	"intx/schema"
)

// A program is a durable function as a row writes one, run here with the
// package's public API as an author writes one.
type (
	block     []statement
	statement struct {
		Await   *ask
		Try     block
		Catch   block
		Finally block
		All     []block
		Each    *selector
		Item    string
		Do      block
		Most    int
		Race    []struct {
			Name string
			Do   block
		}
		Repeat block
		Until  *equals
		If     *equals
		Then   block
		Else   block
		Set    string
		To     selector
		Return *selector
		Fail   *struct{ Code, Message string }
		As     string
	}
	equals struct{ Equals [2]selector }

	selector struct {
		From    *string
		Literal json.RawMessage
		Object  map[string]selector
	}

	ask struct {
		asked
		Prompt *struct {
			Source       event.InferenceSourceRef
			Instructions string
			About        selector
		}
		Gate *struct {
			Type    string
			Request *selector
		}
		Signal *struct {
			Name string
			Of   *string
		}
		Message *struct{}
		Input   *struct{ Kind string }
		Sleep   *struct{ Ms float64 }
		Until   *struct{ At selector }
		Now     *struct{}
		Name    json.RawMessage
		Undo    *undo
	}
	// undo is what takes a step back, kept as the row has it: a row may give
	// what no undo may be. Or it is an ask for the undo of Step.
	undo struct {
		ask
		N        json.RawMessage
		OutputAs json.RawMessage
		Step     *string
	}
	// asked is what a step and an undo may both ask for, and how.
	asked struct {
		Call *struct {
			Tool string
			With selector
		}
		Op *struct {
			Module, Op string
			With       selector
		}
		Child *struct {
			Director, Hash string
			With           selector
		}
		Retry *struct {
			Attempts     float64
			BackoffMs    float64
			MaxBackoffMs *float64
			Only, Unless []string
		}
		TimeoutMs  *float64
		Idempotent bool
	}
)

// variables are a branch's own.
type variables map[string]any

func (s selector) of(vars variables) any {
	switch {
	case s.From != nil:
		var at any = map[string]any(vars)
		for _, key := range strings.Split(*s.From, ".") {
			object, _ := at.(map[string]any)
			at = object[key]
		}
		return at
	case s.Object != nil:
		out := make(map[string]any, len(s.Object))
		for key, value := range s.Object {
			out[key] = value.of(vars)
		}
		return out
	}
	return s.Literal
}

// text is a selector's value where a string has to be.
func (s selector) text(vars variables) (string, error) {
	switch v := s.of(vars).(type) {
	case string:
		return v, nil
	case json.RawMessage:
		var text string
		err := json.Unmarshal(v, &text)
		return text, err
	default:
		return "", fmt.Errorf("%v is no text", v)
	}
}

func (e equals) holds(vars variables) bool {
	a, _ := json.Marshal(e.Equals[0].of(vars))
	b, _ := json.Marshal(e.Equals[1].of(vars))
	return schema.EqualJSON(a, b)
}

// function is the program as a durable function.
func (b block) function(f *durable.Flow, input any) (any, error) {
	value, _, err := b.run(f, variables{"input": input})
	return value, err
}

// branch is a block as a branch: with a copy of the variables, and what it
// returns, else null, as its value.
func (b block) branch(vars variables) func(*durable.Flow) (any, error) {
	return func(f *durable.Flow) (any, error) {
		value, _, err := b.run(f, maps.Clone(vars))
		return value, err
	}
}

// run runs a block in order; returned says that a return ended it.
func (b block) run(f *durable.Flow, vars variables) (value any, returned bool, err error) {
	for _, s := range b {
		if value, returned, err = s.run(f, vars); err != nil || returned {
			return value, returned, err
		}
	}
	return nil, false, nil
}

func (s statement) run(f *durable.Flow, vars variables) (value any, returned bool, err error) {
	keep := func(v any, err error) (any, bool, error) {
		if err == nil && s.As != "" {
			vars[s.As] = v
		}
		return nil, false, err
	}
	switch {
	case s.Await != nil:
		step, err := s.Await.step(vars)
		if err != nil {
			return nil, false, err
		}
		return keep(durable.Await[any](f, step))
	case s.Try != nil:
		return s.try(f, vars)
	case s.All != nil:
		branches := make([]func(*durable.Flow) (any, error), len(s.All))
		for i, b := range s.All {
			branches[i] = b.branch(vars)
		}
		return keep(grouped(durable.AtMost(f, s.most(len(branches)), branches...)))
	case s.Each != nil:
		items, ok := plain(s.Each.of(vars)).([]any)
		if !ok {
			return nil, false, fmt.Errorf("each of what is no list")
		}
		return keep(grouped(durable.Each(f, items, s.most(len(items)), func(f *durable.Flow, item any) (any, error) {
			own := maps.Clone(vars)
			own[s.Item] = item
			value, _, err := s.Do.run(f, own)
			return value, err
		})))
	case s.Race != nil:
		racers := make([]durable.Racer[any], len(s.Race))
		for i, r := range s.Race {
			racers[i] = durable.Racer[any]{Name: r.Name, Do: r.Do.branch(vars)}
		}
		won, err := durable.Race(f, racers...)
		return keep(map[string]any{"winner": won.Winner, "value": won.Value}, err)
	case s.Repeat != nil:
		for {
			if value, returned, err := s.Repeat.run(f, vars); err != nil || returned {
				return value, returned, err
			}
			if s.Until.holds(vars) {
				return nil, false, nil
			}
		}
	case s.If != nil:
		if s.If.holds(vars) {
			return s.Then.run(f, vars)
		}
		return s.Else.run(f, vars)
	case s.Set != "":
		vars[s.Set] = plain(s.To.of(vars))
		return nil, false, nil
	case s.Return != nil:
		return s.Return.of(vars), true, nil
	case s.Fail != nil:
		return nil, false, durable.Fail(s.Fail.Code, s.Fail.Message)
	}
	return nil, false, fmt.Errorf("a statement this interpreter does not know")
}

func (s statement) most(all int) int {
	if s.Most > 0 {
		return s.Most
	}
	return all
}

func grouped(values []any, err error) (any, error) { return values, err }

// try defers its finally, since a branch let go does not come back from the
// step it waits for.
func (s statement) try(f *durable.Flow, vars variables) (value any, returned bool, err error) {
	if s.Finally != nil {
		defer func() {
			if v, r, failed := s.Finally.run(f, vars); r || failed != nil {
				value, returned, err = v, r, failed
			}
		}()
	}
	value, returned, err = s.Try.run(f, vars)
	if err != nil && s.Catch != nil {
		if s.As != "" {
			vars[s.As] = map[string]any{"code": durable.Code(err), "message": messageOf(err)}
		}
		return s.Catch.run(f, vars)
	}
	return value, returned, err
}

func messageOf(err error) string {
	if f, ok := err.(event.Failure); ok {
		return f.Message
	}
	return err.Error()
}

// plain is a value as the variables hold one: decoded, so that a path leads
// into it.
func plain(v any) any {
	raw, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(raw, &out)
	return out
}

func (a asked) step(vars variables) (step durable.Step, ok bool) {
	switch {
	case a.Call != nil:
		step = durable.Call(a.Call.Tool, a.Call.With.of(vars))
	case a.Op != nil:
		step = durable.Op(a.Op.Module, a.Op.Op, a.Op.With.of(vars))
	case a.Child != nil:
		step = durable.Child(a.Child.Director, a.Child.Hash, a.Child.With.of(vars))
	default:
		return step, false
	}
	return a.policy(step), true
}

// milliseconds is a length a row gives. One a time.Duration cannot hold is
// given as one that is refused as it would be.
func milliseconds(ms float64) time.Duration {
	ns := ms * float64(time.Millisecond)
	if ns != math.Trunc(ns) || math.Abs(ns) >= math.MaxInt64 {
		return -time.Millisecond
	}
	return time.Duration(ns)
}

// attempts is a count a row gives, and none for one that is no int.
func attempts(n float64) int {
	if n != math.Trunc(n) || math.Abs(n) > math.MaxInt32 {
		return 0
	}
	return int(n)
}

func (a asked) policy(step durable.Step) durable.Step {
	if r := a.Retry; r != nil {
		policy := durable.Retry{Attempts: attempts(r.Attempts), Backoff: milliseconds(r.BackoffMs), Only: r.Only, Unless: r.Unless}
		if r.MaxBackoffMs != nil {
			policy.MaxBackoff = new(milliseconds(*r.MaxBackoffMs))
		}
		step = step.Retry(policy)
	}
	if a.TimeoutMs != nil {
		step = step.Within(milliseconds(*a.TimeoutMs))
	}
	if a.Idempotent {
		return step.Idempotent()
	}
	// A row says what is asked for, whatever a kind of step has by itself.
	return step.NotIdempotent()
}

// kinds counts what a row asks for in one step.
func (a ask) kinds() int {
	n := 0
	for _, there := range []bool{
		a.Call != nil, a.Op != nil, a.Child != nil, a.Prompt != nil, a.Gate != nil, a.Signal != nil,
		a.Message != nil, a.Input != nil, a.Sleep != nil, a.Until != nil, a.Now != nil,
	} {
		if there {
			n++
		}
	}
	return n
}

// undoing gives a step its undo. What the package has no words for, a step of
// two kinds say, cannot be handed to it and is refused here in its place.
func (u undo) undoing(step durable.Step, vars variables) (durable.Step, error) {
	if u.kinds() != 1 || u.N != nil {
		return step, fmt.Errorf("an undo is one call, op or child, with no n")
	}
	by, err := u.step(vars)
	if err != nil || u.OutputAs == nil {
		return step.UndoneBy(by), err
	}
	var key *string
	if err := json.Unmarshal(u.OutputAs, &key); err != nil || key == nil {
		return step, fmt.Errorf("an undo is told the output under a name, not %s", u.OutputAs)
	}
	return step.UndoneByTelling(*key, by), nil
}

func (a ask) step(vars variables) (durable.Step, error) {
	step, ok := a.asked.step(vars)
	if !ok {
		var err error
		if step, err = a.wait(vars); err != nil {
			return step, err
		}
		step = a.policy(step)
	}
	if a.Name != nil {
		name, err := a.named(vars)
		if err != nil {
			return step, err
		}
		step = step.Named(name)
	}
	if a.Undo != nil && a.kinds() > 0 {
		return a.Undo.undoing(step, vars)
	}
	return step, nil
}

// named is the step's name: a text, or a selector of one.
func (a ask) named(vars variables) (string, error) {
	var name string
	if json.Unmarshal(a.Name, &name) == nil {
		return name, nil
	}
	var s selector
	if err := json.Unmarshal(a.Name, &s); err != nil {
		return "", err
	}
	return s.text(vars)
}

// wait is a step that no undo may be.
func (a ask) wait(vars variables) (step durable.Step, err error) {
	switch {
	case a.Prompt != nil:
		about, err := a.Prompt.About.text(vars)
		return durable.Prompt(a.Prompt.Source, a.Prompt.Instructions, about), err
	case a.Gate != nil:
		var request any
		if a.Gate.Request != nil {
			// A request of null is one, where a nil would be none.
			request, err = json.Marshal(a.Gate.Request.of(vars))
			request = json.RawMessage(request.([]byte))
		}
		if a.Gate.Type == "approval" {
			return durable.Approval(request), err
		}
		return durable.Question(request), err
	case a.Signal != nil && a.Signal.Of != nil:
		return durable.SignalOf(a.Signal.Name, *a.Signal.Of), nil
	case a.Signal != nil:
		return durable.Signal(a.Signal.Name), nil
	case a.Message != nil:
		return durable.Message(), nil
	case a.Input != nil:
		return durable.Input(a.Input.Kind), nil
	case a.Sleep != nil:
		return durable.Sleep(milliseconds(a.Sleep.Ms)), nil
	case a.Until != nil:
		text, err := a.Until.At.text(vars)
		if err != nil {
			return step, err
		}
		return durable.UntilText(text), nil
	case a.Now != nil:
		return durable.Now(), nil
	case a.Undo != nil && a.Undo.Step != nil:
		return durable.Undo(*a.Undo.Step), nil
	}
	return step, fmt.Errorf("a step this interpreter does not know")
}
