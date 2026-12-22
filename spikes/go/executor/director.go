package executor

import (
	"encoding/json"
	"fmt"

	"intx/event"
	"intx/module"
	"intx/state"
)

// Director is the decision function a run executes (§5). Decide is pure:
// the same state and cause give the same commands, and it calls no port.
// An error, or a panic, ends the run with director-error.
type Director interface {
	Ref() string
	Hash() string
	Decide(s *state.Run, cause Cause) ([]Command, error)
}

// Directors resolves a run's director by ref and the hash it is under
// (empty for none); nil means this executor does not hold it.
type Directors func(ref, hash string) Director

// Cause is what a decision is decided on: Started, Input or Outcome.
type Cause interface{ cause() }

// Started is the run's first decision; At is run.started's time.
type Started struct{ At string }

// Input is an input event the run took, handed without its sigs.
type Input struct{ Event event.Event }

// Outcome is an outcome with the intent it answers.
type Outcome struct {
	Event  event.Event
	Intent event.Event
}

func (Started) cause() {}
func (Input) cause()   {}
func (Outcome) cause() {}

// MarshalJSON writes each cause as the protocol spells it, so a director
// in another process, or a script, reads it as it would the reference's.
func (c Started) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Type string `json:"type"`
		At   string `json:"at"`
	}{"started", c.At})
}

func (c Input) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Type  string      `json:"type"`
		Event event.Event `json:"event"`
	}{"input", c.Event})
}

func (c Outcome) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Type   string      `json:"type"`
		Event  event.Event `json:"event"`
		Intent event.Event `json:"intent"`
	}{"outcome", c.Event, c.Intent})
}

// Command is what a decision asks the executor to do.
type Command interface{ command() }

// Append appends a decision; the executor fills the envelope. Decision is
// one of the event package's data types, or a Draft.
type Append struct{ Decision event.Data }

// Draft is a decision as JSON spells it, a kind and its data, for a
// director that writes its commands as JSON. The executor decodes it as
// its kind when it stages it, so a kind it cannot take fails the run
// invalid-commands rather than the director.
type Draft struct {
	kind string
	data json.RawMessage
}

// NewDraft is the decision of kind with data.
func NewDraft(kind string, data json.RawMessage) Draft { return Draft{kind, data} }

func (d Draft) Kind() string { return d.kind }

// decision is the draft decoded as its kind.
func (d Draft) decision() (event.Data, error) { return event.DecodeData(d.kind, d.data) }

// Issue requests a driven op; Input is the issued input, marshalled to JSON
// and checked closed against the op's schema. IntentID is minted when empty.
type Issue struct {
	Port, Op string
	Input    any
	IntentID string
}

// Complete ends the run completed.
type Complete struct{ Output *event.Ref }

// Fail ends the run failed.
type Fail struct{ Error event.Failure }

func (Append) command()   {}
func (Issue) command()    {}
func (Complete) command() {}
func (Fail) command()     {}

// Module is a command of a module the director carries: an event of its
// own to append, or with an intent kind a call of its op, under Key when it
// is not the one the executor derives.
type Module struct {
	Kind          string
	Data          json.RawMessage
	IntentID, Key string
}

func (Module) command() {}

// Carrier is a director that carries modules.
type Carrier interface{ Modules() []*module.Module }

// ModuleReader is a director that decides on the state of its modules as
// well as the run's; DecideWith is then called in Decide's place.
type ModuleReader interface {
	DecideWith(s *module.States, cause Cause) ([]Command, error)
}

// modulesOf are the modules a director carries.
func modulesOf(d Director) []*module.Module {
	if c, ok := d.(Carrier); ok {
		return c.Modules()
	}
	return nil
}

// CheckCommands says why a list of commands cannot be carried out by a
// director that carries modules, or is nil (§5.1, checkCommands).
func CheckCommands(cmds []Command, modules []*module.Module) error {
	ends := 0
	for _, c := range cmds {
		switch c := c.(type) {
		case Complete:
			ends++
		case Fail:
			ends++
			// The node alone fails a run no executor served (§3.1).
			if event.UnservedCode(c.Error.Code) {
				return invalidCommands("fail with code %s, which the node gives", c.Error.Code)
			}
		case Issue:
			if _, ok := event.Idempotent(c.Port, c.Op); !ok {
				return invalidCommands("issue of %s.%s, an op not in PORT_OPS", c.Port, c.Op)
			}
		case Append:
			if err := checkAppend(c); err != nil {
				return err
			}
		case Module:
			if why := module.CheckCommand(modules, c.Kind, c.Data); why != "" {
				return invalidCommands("%s", why)
			}
		case nil:
			return invalidCommands("a nil command")
		}
	}
	if ends > 1 {
		return invalidCommands("%d complete or fail commands, and a decision takes at most one", ends)
	}
	return nil
}

func checkAppend(a Append) error {
	if a.Decision == nil {
		return invalidCommands("append of no event")
	}
	kind := a.Decision.Kind()
	k := event.Classify(kind)
	switch {
	case k.Class != event.ClassDecision || k.Module != "":
		return invalidCommands("append of %s, which is not a kernel decision", kind)
	case kind == event.KindDirectorResolved || event.Terminal(kind):
		return invalidCommands("append of %s, which the executor appends itself", kind)
	case kind == event.KindValuesErased:
		return invalidCommands("append of %s, which the node appends", kind)
	}
	return nil
}

func invalidCommands(format string, args ...any) event.Failure {
	return event.Failure{Code: "invalid-commands", Message: fmt.Sprintf(format, args...)}
}
