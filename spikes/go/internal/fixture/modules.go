package fixture

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"intx/module"
	"intx/schema"
	"intx/state"
)

// written is a module as modules/registry.json has it: its shapes as JSON
// Schema, and its state by name, since a reducer is code.
type written struct {
	Name    string
	Version int
	Reads   []int
	Events  map[string]json.RawMessage
	Ops     map[string]struct {
		Input, Output json.RawMessage
		Idempotent    bool
	}
	Inputs map[string]json.RawMessage
	State  string
}

func shapes(raws map[string]json.RawMessage) map[string]*schema.Shape {
	out := make(map[string]*schema.Shape, len(raws))
	for name, raw := range raws {
		out[name] = schema.MustCompile(string(raw))
	}
	return out
}

func trap() any { panic("module code ran") }

// reducer is the state a registry names; nil is the default one.
func reducer(name string) (*module.Reducer, error) {
	switch name {
	case "default":
		return nil, nil
	case "traps":
		return &module.Reducer{
			Init:   trap,
			Reduce: func(any, module.Event, *state.Run) any { return trap() },
		}, nil
	case "versions":
		return &module.Reducer{
			Init: func() any { return []int{} },
			Reduce: func(s any, e module.Event, _ *state.Run) any {
				seen := s.([]int)
				return append(seen[:len(seen):len(seen)], e.Version)
			},
		}, nil
	}
	return nil, fmt.Errorf("no state %q", name)
}

func (w written) module() (*module.Module, error) {
	own, err := reducer(w.State)
	if err != nil {
		return nil, err
	}
	ops := make(map[string]module.Op, len(w.Ops))
	for name, op := range w.Ops {
		ops[name] = module.Op{
			Input: schema.MustCompile(string(op.Input)), Output: schema.MustCompile(string(op.Output)), Idempotent: op.Idempotent,
		}
	}
	return &module.Module{
		Name: w.Name, Version: w.Version, Reads: w.Reads,
		Events: shapes(w.Events), Ops: ops, Inputs: shapes(w.Inputs), State: own,
	}, nil
}

// registry is every module the rows and scenarios name, read once.
var registry = sync.OnceValues(func() (map[string]*module.Module, error) {
	p, err := protocolPath("src", "conformance", "modules", "registry.json")
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	var all map[string]written
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, fmt.Errorf("modules/registry.json: %w", err)
	}
	out := make(map[string]*module.Module, len(all))
	for name, w := range all {
		if out[name], err = w.module(); err != nil {
			return nil, fmt.Errorf("modules/registry.json: %s: %w", name, err)
		}
	}
	return out, nil
})

// Module is the module rows and scenarios call name. A name the registry
// lacks is a broken corpus, so it panics.
func Module(name string) *module.Module {
	all, err := registry()
	if err != nil {
		panic(err)
	}
	m, ok := all[name]
	if !ok {
		panic(fmt.Sprintf("modules/registry.json has no %q", name))
	}
	return m
}

// Carried are the modules of names.
func Carried(names []string) []*module.Module {
	out := make([]*module.Module, len(names))
	for i, name := range names {
		out[i] = Module(name)
	}
	return out
}
