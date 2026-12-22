// Package rows answers the protocol's language-neutral rows: each subject
// is one pure function of this implementation, given and answering JSON.
package rows

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"intx/event"
	"intx/internal/fixture"
	"intx/state"
)

// Refused is the answer of a function that refuses what it is given.
type Refused struct {
	Refused struct {
		Code string `json:"code"`
	} `json:"refused"`
}

func refused(code string) Refused {
	var r Refused
	r.Refused.Code = code
	return r
}

// verdict is "accepted", or the refusal under code.
func verdict(ok bool, code string) any {
	if ok {
		return "accepted"
	}
	return refused(code)
}

// Rows answers rows, checking events with one codec.
type Rows struct {
	codec    *event.Codec
	subjects map[string]func(json.RawMessage) (any, error)
}

// on makes a subject of a function of what it is given, decoded.
func on[T any](f func(T) (any, error)) func(json.RawMessage) (any, error) {
	return func(raw json.RawMessage) (any, error) {
		var given T
		if err := json.Unmarshal(raw, &given); err != nil {
			return nil, err
		}
		return f(given)
	}
}

// total is on for a function that cannot fail.
func total[T any](f func(T) any) func(json.RawMessage) (any, error) {
	return on(func(given T) (any, error) { return f(given), nil })
}

// New answers rows by the schema published with the protocol.
func New() (*Rows, error) {
	codec, err := fixture.Codec()
	if err != nil {
		return nil, err
	}
	r := &Rows{codec: codec, subjects: map[string]func(json.RawMessage) (any, error){}}
	for _, group := range []map[string]func(json.RawMessage) (any, error){
		r.values(), r.reads(), r.inputs(), r.logs(), r.nodes(), r.moduleSubjects(), protocol(),
	} {
		maps.Copy(r.subjects, group)
	}
	return r, nil
}

// Subjects are the functions this implementation answers for.
func (r *Rows) Subjects() []string { return slices.Sorted(maps.Keys(r.subjects)) }

// Answer calls a subject; ok is false for one this implementation has not.
func (r *Rows) Answer(subject string, given json.RawMessage) (answer any, ok bool, err error) {
	call, ok := r.subjects[subject]
	if !ok {
		return nil, false, nil
	}
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("panic: %v", v)
		}
	}()
	answer, err = call(given)
	return answer, true, err
}

type log = fixture.TransitionGiven

// fold is the state of the log a row gives.
func (r *Rows) fold(given *log) (*state.Run, error) {
	if given == nil {
		return state.New(), nil
	}
	events, err := given.Parse(r.codec)
	return state.Fold(nil, events), err
}

// trees folds the log of a run and those of its tree, the run's first.
func (r *Rows) trees(run log, tree []log) ([]event.Event, []*state.Run, error) {
	events, err := run.Parse(r.codec)
	if err != nil {
		return nil, nil, err
	}
	states := []*state.Run{state.Fold(nil, events)}
	for _, other := range tree {
		s, err := r.fold(&other)
		if err != nil {
			return nil, nil, err
		}
		states = append(states, s)
	}
	return events, states, nil
}
