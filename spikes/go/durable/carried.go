package durable

import (
	"encoding/json"
	"fmt"
	"slices"

	"intx/event"
	"intx/executor"
	"intx/module"
)

const (
	// codeNotCarried is the code of a step that asks for a part the code
	// around the function lacks.
	codeNotCarried = "not-carried"
	// codeArguments is that of an op whose module refuses its arguments.
	codeArguments = "invalid-arguments"
)

// lacks says why the code cannot make a step, by the step or its undo, or is
// nil. What is not there at all is said before arguments that do not fit.
func (d *decision) lacks(r record) *event.Failure {
	own := d.lacksFor(r.asks, false)
	if r.Undo == nil || r.isUndoing() || own != nil && own.Code == codeNotCarried {
		return own
	}
	undo := d.lacksFor(r.Undo.asks, r.Undo.OutputAs != nil)
	if own == nil || undo != nil && undo.Code == codeNotCarried {
		return undo
	}
	return own
}

// holds says whether the log holds the step of an id as one that asks this:
// it then goes on by the log, whatever the code carries by now. Its undo
// counts where that is what lacks, since the same step may have been asked
// for before without it.
func (d *decision) holds(id string, r record) bool {
	b := d.steps.byID[id]
	if b == nil || b.unread || !r.same(b.record) {
		return false
	}
	return r.Undo == nil || r.isUndoing() || d.lacksFor(r.Undo.asks, r.Undo.OutputAs != nil) == nil || r.sameUndo(b.record)
}

// lacksFor is lacks for one of the two. told says that the arguments are not
// whole yet: the output of the step is to be one of them.
func (d *decision) lacksFor(a asks, told bool) *event.Failure {
	switch {
	case a.Child != nil:
		isHeld := func(c executor.Director) bool { return c.Ref() == a.Child.Director }
		if d.director.children != nil && !slices.ContainsFunc(d.director.children, isHeld) {
			return notCarried("director", a.Child.Director)
		}
	case a.Input != nil:
		if name := event.Classify(a.Input.Kind).Module; d.carried(name) == nil {
			return notCarried("module", name)
		}
	case a.Op != nil:
		m := d.carried(a.Op.Module)
		if m == nil {
			return notCarried("module", a.Op.Module)
		}
		name := a.Op.Module + ":" + a.Op.Op
		if _, ok := m.Ops[a.Op.Op]; !ok {
			return notCarried("op", name)
		}
		if told {
			return nil
		}
		with := a.Op.With
		if with == nil {
			with = json.RawMessage("null")
		}
		if why := module.CheckCommand(d.director.modules, "intent."+name, with); why != "" {
			return &event.Failure{Code: codeArguments, Message: why}
		}
	}
	return nil
}

func notCarried(what, name string) *event.Failure {
	return &event.Failure{Code: codeNotCarried, Message: fmt.Sprintf("the director of this run carries no %s %q", what, name)}
}

// carried is the module of a name where the run declares it at the version
// the code has, or nil. Code may bring one the run has yet to declare.
func (d *decision) carried(name string) *module.Module {
	m := module.Named(d.director.modules, name)
	if m == nil || !slices.Contains(d.Status.Modules, m.Ref()) {
		return nil
	}
	return m
}
