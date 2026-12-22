package module

import (
	"encoding/json"
	"fmt"
	"maps"

	"intx/event"
	"intx/payload"
	"intx/state"
)

// Slot is a held module's place in a run's state. Unread is the version a
// run declares that the module does not read; Absent says a value of the
// module's was not there to fold. Either stops its fold.
type Slot struct {
	State  any
	Unread int
	Absent bool
}

// States is a run's state with that of each module held beside it.
type States struct {
	*state.Run
	Slots map[string]Slot
}

// Apply folds one event more into s, for the modules held.
func (s *States) Apply(modules []*Module, e event.Event) {
	s.Run.Apply(e)
	if d, ok := e.Data.(event.DirectorResolvedData); ok {
		s.declare(modules, d.Modules)
	} else if m := Named(modules, event.Classify(e.Kind).Module); m != nil {
		s.reduce(m, e)
	}
}

// Clone is a copy that folds on apart from s.
func (s *States) Clone() *States { return &States{Run: s.Run.Clone(), Slots: maps.Clone(s.Slots)} }

// Fold continues from, states folded to some head (nil for none), with
// events, for the modules held. A module's reducer runs here, so what it
// panics with goes on to the caller.
func Fold(modules []*Module, from *States, events []event.Event) *States {
	s := &States{Run: state.New(), Slots: map[string]Slot{}}
	if from != nil {
		s = from.Clone()
	}
	for _, e := range events {
		s.Apply(modules, e)
	}
	return s
}

// Of is a held module's state, its initial one before any of its events.
func (s *States) Of(m *Module) any {
	if slot, ok := s.Slots[m.Name]; ok {
		return slot.State
	}
	return m.reducer().Init()
}

func (s *States) declare(modules []*Module, declared []event.ModuleRef) {
	for _, ref := range declared {
		m := Named(modules, ref.Name)
		if m == nil || m.reads(ref.Version) || s.Slots[ref.Name].Unread != 0 {
			continue
		}
		s.Slots[ref.Name] = Slot{State: m.reducer().Init(), Unread: ref.Version}
	}
}

func (s *States) reduce(m *Module, e event.Event) {
	slot, folded := s.Slots[m.Name]
	version := 0
	for _, ref := range s.Run.Status.Modules {
		if ref.Name == m.Name {
			version = ref.Version
		}
	}
	if version == 0 || slot.Unread != 0 || slot.Absent {
		return
	}
	r := m.reducer()
	if len(payload.Absent([]payload.Event{payload.Of(e)})) > 0 {
		s.Slots[m.Name] = Slot{State: r.Init(), Absent: true}
		return
	}
	if !folded {
		slot.State = r.Init()
	}
	slot.State = r.Reduce(slot.State, viewOf(e, version), s.Run)
	s.Slots[m.Name] = slot
}

func viewOf(e event.Event, version int) Event {
	k := event.Classify(e.Kind)
	view := Event{Class: k.Class, Name: k.Name, Version: version}
	switch d := e.Data.(type) {
	case event.ModuleDecisionData:
		view.Value = d.Data
	case event.ModuleInputData:
		view.Value = d.Data
	case event.IntentData:
		view.Name, view.Value = k.Op, d.Input
	case event.OutcomeData:
		view.Name = k.Op
		view.Value, _ = json.Marshal(d.Result)
	}
	return view
}

// lists is the state of a module that gives no reducer: by name, the data
// of its events and inputs and the results of its ops, each in log order.
type lists = map[string][]json.RawMessage

func (m *Module) reducer() Reducer {
	if m.State != nil {
		return *m.State
	}
	return Reducer{
		Init: func() any {
			out := lists{}
			for name := range m.Events {
				out[name] = []json.RawMessage{}
			}
			for name := range m.Inputs {
				out[name] = []json.RawMessage{}
			}
			for name := range m.Ops {
				out[name] = []json.RawMessage{}
			}
			return out
		},
		Reduce: func(s any, e Event, _ *state.Run) any {
			if e.Class == event.ClassIntent {
				return s
			}
			out := maps.Clone(s.(lists))
			held := out[e.Name]
			out[e.Name] = append(held[:len(held):len(held)], e.Value)
			return out
		},
	}
}

// Read is a log read whole.
type Read struct {
	*States
	// Unknown are the modules the run declares, at versions, that the
	// reader does not read.
	Unknown []event.ModuleRef
	Absent  []payload.AbsentValue
}

// ReadLog folds a log for a reader holding modules. An event that is no
// kernel kind and no kind of a module the run then declares is refused.
func ReadLog(modules []*Module, events []event.Event) (*Read, *event.Failure) {
	var declared []event.ModuleRef
	unknown, seen := []event.ModuleRef{}, map[event.ModuleRef]bool{}
	for _, e := range events {
		if e.V != event.Format {
			f := (&event.UnsupportedFormat{Seq: e.Seq, V: e.V}).Failure()
			return nil, &f
		}
		if d, ok := e.Data.(event.DirectorResolvedData); ok {
			declared = d.Modules
			for _, ref := range declared {
				if m := Named(modules, ref.Name); !seen[ref] && (m == nil || !m.reads(ref.Version)) {
					unknown = append(unknown, ref)
				}
				seen[ref] = true
			}
		}
		k := event.Classify(e.Kind)
		known := k.Known && k.Module == ""
		for _, ref := range declared {
			known = known || (k.Known && ref.Name == k.Module)
		}
		if !known {
			return nil, &event.Failure{Code: "unknown-kind",
				Message: fmt.Sprintf("seq %d: %s is neither a kernel kind nor a kind of a module the run declares", e.Seq, e.Kind)}
		}
	}
	return &Read{Fold(modules, nil, events), unknown, payload.Absent(payload.All(events))}, nil
}

// VersionProblem says why a director carrying modules may not go on with a
// run its state was folded from, or is nil.
func VersionProblem(directorRef string, modules []*Module, s *States) *event.Failure {
	for _, m := range modules {
		unread := s.Slots[m.Name].Unread
		if unread == 0 {
			continue
		}
		reads := ""
		for _, version := range m.Reads {
			reads += fmt.Sprintf("%d, ", version)
		}
		hint := ""
		if unread < m.Version {
			hint = fmt.Sprintf("; add reads: [%d] to %s", unread, m.Name)
		}
		return &event.Failure{Code: "module-version", Message: fmt.Sprintf(
			"director %q carries %s@%d, which reads %s%d, and the run was written under %s@%d%s",
			directorRef, m.Name, m.Version, reads, m.Version, m.Name, unread, hint)}
	}
	return nil
}
