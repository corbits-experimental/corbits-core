// Package durable runs a run as an ordinary Go function: it awaits steps,
// each recorded in the run's log, and is run again from its start at every
// decision, handed what its steps gave in the order they settled. It is a
// director like any other, and the log it writes is the format of the
// durable rules, version 1, which an engine in any language goes on with.
//
//	order := durable.New("order", hash, func(f *durable.Flow, o Order) (string, error) {
//		charge, err := durable.Await[string](f, durable.Call("charge", o).
//			UndoneBy(durable.Call("refund", o)))
//		if err != nil {
//			return "", err
//		}
//		return charge, durable.Do(f, durable.Call("ship", o))
//	})
//
// The function must do the same whenever it is run again: it reads no clock,
// draws no random number and waits for nothing but its steps.
package durable

import (
	"encoding/json"
	"errors"
	"fmt"

	"intx/event"
	"intx/executor"
	"intx/module"
	"intx/state"
)

// Director runs one function.
type Director struct {
	ref, hash string
	modules   []*module.Module
	function  func(f *Flow, input json.RawMessage) (any, error)
	// children are the directors the function may start, nil where the code
	// holds no such list.
	children []executor.Director
}

// New makes a director of a function. In is what its run's trigger brings
// and Out what the run completes with, both as JSON. The hash names this
// version of the code, and modules are those whose ops and inputs it uses.
func New[In, Out any](ref, hash string, function func(*Flow, In) (Out, error), modules ...*module.Module) *Director {
	carried := append([]*module.Module{Module}, modules...)
	return &Director{ref: ref, hash: hash, modules: carried, function: func(f *Flow, input json.RawMessage) (any, error) {
		var in In
		if err := json.Unmarshal(input, &in); err != nil {
			return nil, fmt.Errorf("the run's payload: %w", err)
		}
		return function(f, in)
	}}
}

// Starting is the director with the list of those its function may start. A
// Child of any other is then refused with the code not-carried, where one of
// a director with no list is the node's to judge.
func (d *Director) Starting(children ...executor.Director) *Director {
	out := *d
	out.children = append([]executor.Director{}, children...)
	return &out
}

// Children makes the directors it may start known wherever it is.
func (d *Director) Children() []executor.Director { return d.children }

func (d *Director) Ref() string               { return d.ref }
func (d *Director) Hash() string              { return d.hash }
func (d *Director) Modules() []*module.Module { return d.modules }

// Decide is refused: a durable function is decided on with its module's
// state, which DecideWith is given.
func (d *Director) Decide(*state.Run, executor.Cause) ([]executor.Command, error) {
	return nil, errors.New("a durable function is decided on with its module's state")
}

// DecideWith is one decision.
func (d *Director) DecideWith(s *module.States, cause executor.Cause) ([]executor.Command, error) {
	e := newDecision(d, s, cause)
	e.decide(cause)
	return e.commands, e.err
}

const (
	// codeThrew is the code of an error that holds none.
	codeThrew = "threw"
	// codeChildFailed stands for a code only a node may end a run with.
	codeChildFailed = "child-failed"
)

// Fail is an error with a code of the author's own, for a function to end
// with.
func Fail(code, message string) error { return event.Failure{Code: code, Message: message} }

// failureOf is an error as the log records it. One that wraps a failure
// keeps its code, and says what it was wrapped in.
func failureOf(err error) event.Failure {
	if f, ok := err.(event.Failure); ok {
		if f.Code == "" {
			f.Code = codeThrew
		}
		return f
	}
	f := event.Failure{Code: codeThrew, Message: err.Error()}
	if inner, ok := errors.AsType[event.Failure](err); ok && inner.Code != "" {
		f.Code = inner.Code
	}
	return f
}

// Code is the code an error would end the function with: a failed step's
// own, or threw for an error that holds none.
func Code(err error) string { return failureOf(err).Code }
