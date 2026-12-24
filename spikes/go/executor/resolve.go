package executor

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"intx/event"
	"intx/held"
	"intx/module"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// kept is a run's state and the modules it was folded with.
type kept struct {
	state   *module.States
	modules []*module.Module
}

func (x *Executor) keptOf(runID string) kept {
	x.mu.Lock()
	defer x.mu.Unlock()
	return x.states[runID]
}

// keep remembers a run's state for its next Run, or forgets it for none.
func (x *Executor) keep(runID string, k kept) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if k.state == nil {
		delete(x.states, runID)
	} else {
		x.states[runID] = k
	}
}

// resolve reads the run and finds its director, before any lease is asked
// for. A result is why this executor does not take the run on.
func (r *runner) resolve(ctx context.Context) (*Result, error) {
	k := r.x.keptOf(r.runID)
	stopped := func(status Status, head int64, refusal *event.Failure) *Result {
		r.x.keep(r.runID, kept{})
		return &Result{Status: status, Head: head, Refusal: refusal}
	}
	seen, refusal, err := r.read(ctx, k)
	if err != nil {
		return nil, err
	}
	head := int64(0)
	if k.state != nil {
		head = k.state.Head
	}
	if refusal != nil {
		return stopped(Refused, head, refusal), nil
	}
	if seen.Head == 0 {
		return &Result{Status: Idle}, nil
	}
	s := seen.Status
	hash := s.StartHash
	if s.DirectorHash != nil {
		hash = *s.DirectorHash
	}
	r.director = r.held(seen, hash)
	fails := r.x.opts.FailUnresolved != nil && r.x.opts.FailUnresolved(s.DirectorRef)
	if r.director == nil && !fails && !seen.Ended() {
		return stopped(Unresolved, seen.Head, nil), nil
	}
	r.modules = modulesOf(r.director)
	if !slices.Equal(r.modules, k.modules) {
		if seen, refusal, err = r.read(ctx, kept{modules: r.modules}); err != nil {
			return nil, err
		}
		if refusal != nil {
			return stopped(Refused, head, refusal), nil
		}
	}
	if refusal := r.moduleRefusal(seen); refusal != nil {
		return stopped(Refused, seen.Head, refusal), nil
	}
	r.st = seen
	return nil, nil
}

// held is the director a run is resolved to: the one of the hash it last went
// on under, where it is parked and that is held, else as Directors resolve
// the hash it is under.
func (r *runner) held(s *module.States, hash string) Director {
	ref := s.Status.DirectorRef
	if wentOn, parked := s.WentOnUnder(); parked && wentOn != hash {
		if d := r.x.opts.Directors(ref, wentOn); d != nil && d.Ref() == ref && d.Hash() == wentOn {
			return d
		}
	}
	return r.x.opts.Directors(ref, hash)
}

// read folds what the log holds past k's state, its spilled values put
// back. The failure says why the run cannot be carried on: a format this
// executor does not read, or a value its state holds that is nowhere.
func (r *runner) read(ctx context.Context, k kept) (*module.States, *event.Failure, error) {
	var run *state.Run
	from := int64(1)
	if k.state != nil {
		run, from = k.state.Run, k.state.Head+1
	}
	events, err := r.x.opts.Ports.LogStore.Read(ctx, port.ReadRequest{RunID: r.runID, FromSeq: from})
	if format, ok := errors.AsType[*event.UnsupportedFormat](err); ok {
		return nil, new(format.Failure()), nil
	}
	if err != nil {
		return nil, nil, err
	}
	for _, e := range events {
		if e.V != event.Format {
			return nil, new((&event.UnsupportedFormat{Seq: e.Seq, V: e.V}).Failure()), nil
		}
	}
	events, absent, err := r.filled(ctx, events)
	if err != nil {
		return nil, nil, err
	}
	// A module's reducer runs here, and may panic.
	st, err := safely(func() (*module.States, error) { return module.Fold(k.modules, k.state, events), nil })
	if err != nil || len(absent) == 0 || st.Ended() {
		return st, nil, err
	}
	refusal, err := absentRefusal(r.runID, run, events, absent)
	return st, refusal, err
}

// filled are events with the values their blobs name put back, and those
// that are nowhere.
func (r *runner) filled(ctx context.Context, events []event.Event) ([]event.Event, []payload.AbsentValue, error) {
	if !slices.ContainsFunc(events, func(e event.Event) bool { return len(e.Blobs) > 0 }) {
		return events, nil, nil
	}
	all := payload.All(events)
	if r.x.opts.Ports.Blobs == nil {
		return events, payload.Absent(all), nil
	}
	all, absent, err := payload.Fill(ctx, r.x.opts.Ports.Blobs, r.runID, all, payload.ErasedBy(all))
	if err != nil {
		return nil, nil, err
	}
	events, err = payload.Parsed(all)
	return events, absent, err
}

// absentRefusal refuses a run whose state holds a value that is absent.
func absentRefusal(runID string, from *state.Run, events []event.Event, absent []payload.AbsentValue) (*event.Failure, error) {
	positions := make([]event.Position, len(absent))
	for i, a := range absent {
		positions[i] = event.Position{Seq: a.Seq, Path: a.Path}
	}
	needed, err := held.Values(from, events, positions)
	if err != nil {
		return nil, err
	}
	var named []string
	for i, a := range absent {
		if slices.Contains(needed, positions[i]) {
			named = append(named, fmt.Sprintf("seq %d %s %s", a.Seq, a.Path, a.Blob))
		}
	}
	if len(named) == 0 {
		return nil, nil
	}
	return &event.Failure{Code: "blobs-absent", Message: fmt.Sprintf(
		"run %s names values its blob store does not hold: %s", runID, strings.Join(named, ", "))}, nil
}

// moduleRefusal says why the director's modules cannot go on with the run
// here: one cannot read what it was written under, or has no adapter.
func (r *runner) moduleRefusal(st *module.States) *event.Failure {
	if r.director == nil {
		return nil
	}
	for _, m := range r.modules {
		if f := module.VersionProblem(r.director.Ref(), []*module.Module{m}, st); f != nil {
			return f
		}
		if why := adapterProblem(m, r.x.opts.Ports.Modules); why != "" {
			return &event.Failure{Code: "unserved-module", Message: fmt.Sprintf(
				"director %q uses %s@%d, and %s", r.director.Ref(), m.Name, m.Version, why)}
		}
	}
	return nil
}

func adapterProblem(m *module.Module, adapters map[string]Adapter) string {
	adapter, given := adapters[m.Name]
	if len(m.Ops) > 0 && !given {
		return fmt.Sprintf("no %q adapter was given", m.Name)
	}
	for _, op := range slices.Sorted(maps.Keys(m.Ops)) {
		if adapter[op] == nil {
			return fmt.Sprintf("the %q adapter has no %s op", m.Name, op)
		}
	}
	return ""
}
