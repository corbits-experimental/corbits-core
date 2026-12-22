// Package module is a module of the protocol: the events, ops and inputs a
// director adds to the kernel's, each of a shape the module gives, and the
// state folded over them beside the kernel's own.
package module

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"intx/event"
	"intx/schema"
	"intx/state"
)

// Module is a module as a director carries it and a reader holds it.
type Module struct {
	Name    string
	Version int
	// Reads are the earlier versions whose events this one folds.
	Reads  []int
	Events map[string]*schema.Shape
	Ops    map[string]Op
	Inputs map[string]*schema.Shape
	// State folds the module's own events; nil keeps a list per name.
	State *Reducer
}

// Op is a call a module makes through its adapter.
type Op struct {
	Input, Output *schema.Shape
	Idempotent    bool
}

// Reducer is a module's own fold: Init is its state before any event, and
// Reduce the state after one, given the kernel's state after it.
type Reducer struct {
	Init   func() any
	Reduce func(s any, e Event, kernel *state.Run) any
}

// Event is one of a module's own events as its reducer sees it. Value is a
// decision's or an input's data, an intent's input or an outcome's result.
type Event struct {
	Class   event.Class
	Name    string
	Version int
	Value   json.RawMessage
}

// Ref names the module and its version.
func (m *Module) Ref() event.ModuleRef { return event.ModuleRef{Name: m.Name, Version: m.Version} }

// Refs are the refs of modules, as director.resolved declares them.
func Refs(modules []*Module) []event.ModuleRef {
	var refs []event.ModuleRef
	for _, m := range modules {
		refs = append(refs, m.Ref())
	}
	return refs
}

// Named is the module of a name, or nil.
func Named(modules []*Module, name string) *Module {
	if i := slices.IndexFunc(modules, func(m *Module) bool { return m.Name == name }); i >= 0 {
		return modules[i]
	}
	return nil
}

// OpOf is the op an intent of kind calls; ok is false when no module here
// has it.
func OpOf(modules []*Module, kind string) (m *Module, name string, op Op, ok bool) {
	k := event.Classify(kind)
	if m = Named(modules, k.Module); m == nil || k.Module == "" || k.Class != event.ClassIntent {
		return nil, "", Op{}, false
	}
	op, ok = m.Ops[k.Op]
	return m, k.Op, op, ok
}

func (m *Module) reads(version int) bool {
	return version == m.Version || slices.Contains(m.Reads, version)
}

// schemas are a module's shapes as their JSON Schemas.
type schemas map[string]json.RawMessage

func jsonOf(shapes map[string]*schema.Shape) schemas {
	out := schemas{}
	for name, s := range shapes {
		out[name] = s.JSON
	}
	return out
}

// Schema is what a reader with no code of the module's reads of it.
func (m *Module) Schema() map[string]any {
	ops := map[string]any{}
	for name, op := range m.Ops {
		ops[name] = schemas{"input": op.Input.JSON, "output": op.Output.JSON}
	}
	out := map[string]any{"name": m.Name, "version": m.Version, "events": jsonOf(m.Events), "ops": ops, "inputs": jsonOf(m.Inputs)}
	if len(m.Reads) > 0 {
		out["reads"] = m.Reads
	}
	return out
}

// CheckCommand says why a director may not append an event, or call an op,
// of kind with data, or is empty.
func CheckCommand(modules []*Module, kind string, data json.RawMessage) string {
	k := event.Classify(kind)
	if k.Module == "" || (k.Class != event.ClassDecision && k.Class != event.ClassIntent) {
		return fmt.Sprintf("module command of %s, which is not a module's event or op", kind)
	}
	m := Named(modules, k.Module)
	if m == nil {
		return fmt.Sprintf("module command of %s: the director carries no module %s", kind, k.Module)
	}
	shape := m.Events[k.Name]
	if k.Class == event.ClassIntent {
		shape = m.Ops[k.Op].Input
	}
	if shape == nil {
		return fmt.Sprintf("module command of %s: %s has none of that name", kind, k.Module)
	}
	if issues := shape.Check(data); len(issues) > 0 {
		return kind + ": " + strings.Join(issues, "; ")
	}
	return ""
}

// CheckInput says why the run's modules do not take an input of kind with
// data, or is nil.
func CheckInput(modules []*Module, kind string, data json.RawMessage) *event.Failure {
	k := event.Classify(kind)
	if k.Module == "" {
		return nil
	}
	m := Named(modules, k.Module)
	if m == nil {
		return &event.Failure{Code: "unknown-module", Message: fmt.Sprintf("%s: the run declares no module %s", kind, k.Module)}
	}
	shape, ok := m.Inputs[k.Name]
	if !ok {
		return &event.Failure{Code: "invalid-input", Message: fmt.Sprintf("%s has no input %s", k.Module, k.Name)}
	}
	if issues := shape.Check(data); len(issues) > 0 {
		return &event.Failure{Code: "invalid-input", Message: kind + ": " + strings.Join(issues, "; ")}
	}
	return nil
}
