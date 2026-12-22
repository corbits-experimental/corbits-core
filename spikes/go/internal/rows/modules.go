package rows

import (
	"encoding/json"

	"intx/blob"
	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/module"
	"intx/payload"
	"intx/state"
	"intx/wire"
)

func (r *Rows) moduleRead(given struct {
	Run     log
	Modules []string
}) (out any, err error) {
	events, err := given.Run.Parse(r.codec)
	if err != nil {
		return nil, err
	}
	defer func() {
		// A module's own reducer threw.
		if recover() != nil {
			out = map[string]bool{"threw": true}
		}
	}()
	holding := fixture.Carried(given.Modules)
	read, failure := module.ReadLog(holding, events)
	if failure != nil {
		return map[string]any{"error": failure}, nil
	}
	states := map[string]any{}
	for i, name := range given.Modules {
		states[name] = read.Of(holding[i])
	}
	return map[string]any{"state": read.Run, "modules": states, "unknown": read.Unknown, "absent": read.Absent}, nil
}

func (r *Rows) applyDecision(given struct {
	Run   log
	Draft struct {
		Kind string
		Data json.RawMessage
	}
}) (any, error) {
	s, err := r.fold(&given.Run)
	if err != nil {
		return nil, err
	}
	d, err := event.DecodeData(given.Draft.Kind, given.Draft.Data)
	if err != nil {
		return nil, err
	}
	return s.With(d), nil
}

func commands(given struct {
	Commands []json.RawMessage
	Modules  []string
}) (any, error) {
	cmds, err := executor.ParseCommands(given.Commands)
	if err != nil {
		return nil, err
	}
	if err := executor.CheckCommands(cmds, fixture.Carried(given.Modules)); err != nil {
		return map[string]string{"why": err.Error()}, nil
	}
	return "accepted", nil
}

// director is one a row names, which decides nothing.
type director struct {
	Name    string     `json:"ref"`
	Version string     `json:"hash"`
	Starts  []director `json:"directors"`
}

func (d director) Ref() string  { return d.Name }
func (d director) Hash() string { return d.Version }
func (d director) Decide(*state.Run, executor.Cause) ([]executor.Command, error) {
	return nil, nil
}
func (d director) Children() []executor.Director { return directors(d.Starts) }

func directors(from []director) []executor.Director {
	out := make([]executor.Director, len(from))
	for i, d := range from {
		out[i] = d
	}
	return out
}

func registry(given struct {
	Directors, Previous []director
	Asks                []struct{ Ref, Hash string }
}) any {
	resolve, err := executor.Registry(directors(given.Directors), directors(given.Previous))
	if err != nil {
		return map[string]bool{"threw": true}
	}
	found := make([]any, len(given.Asks))
	for i, ask := range given.Asks {
		if d := resolve(ask.Ref, ask.Hash); d != nil {
			found[i] = d.Hash()
		}
	}
	return found
}

func (r *Rows) moduleSubjects() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"module.read":        on(r.moduleRead),
		"module.schema":      total(func(given struct{ Module string }) any { return fixture.Module(given.Module).Schema() }),
		"run.apply-decision": on(r.applyDecision),
		"director.commands":  on(commands),
		"director.registry":  total(registry),
	}
}

func protocol() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"protocol.constants": total(func(struct{}) any {
			return map[string]any{
				"format": event.Format, "maxDepth": event.MaxDepth, "maxEventBytes": event.MaxEventBytes,
				"maxBlobBytes": blob.MaxBytes, "spillOverBytes": payload.SpillOver,
				"viewNames": state.ViewNames, "headLength": wire.HeadLength,
			}
		}),
		"protocol.operations": total(func(struct{}) any { return wire.Operations }),
		"protocol.route":      total(func(given struct{ Operation string }) any { return wire.Route(given.Operation) }),
		"http.problem": total(func(given struct{ Failure event.Failure }) any {
			status, body := wire.ProblemOf(given.Failure)
			return map[string]any{"status": status, "body": body}
		}),
		"http.failure": total(func(given struct {
			Status  int
			Problem wire.Problem
		}) any {
			return wire.FailureOf(given.Status, given.Problem)
		}),
	}
}
