package scenario

import (
	"encoding/json"
	"errors"

	"intx/executor"
	"intx/internal/fixture"
	"intx/module"
	"intx/state"
)

// director is the scenario's director as every executor holds it, its
// hash as each is told: one script of decisions, taken in order across
// them all.
type director struct {
	w      *world
	script ScriptedDirector
	taken  int
}

// of is the director under hash, the script's own when empty.
func (d *director) of(hash string) executor.Director {
	if hash == "" {
		hash = d.script.Hash
	}
	return hashed{d, hash, fixture.Carried(d.script.Modules)}
}

type hashed struct {
	d       *director
	hash    string
	modules []*module.Module
}

func (h hashed) Ref() string               { return h.d.script.Ref }
func (h hashed) Hash() string              { return h.hash }
func (h hashed) Modules() []*module.Module { return h.modules }

// Decide takes the next decision, checks the cause and state it is given
// against the decision's patterns, and returns its commands or throws.
func (h hashed) Decide(s *state.Run, cause executor.Cause) ([]executor.Command, error) {
	w, script := h.d.w, h.d.script
	n := 0
	w.locked(func() {
		h.d.taken++
		n = h.d.taken
		w.ledger.deciding(cause, n)
	})
	seenCause := mustJSON(cause)
	if n > len(script.Decisions) {
		w.problem("decide %d is not scripted: %s [scenario.decision.past-last]", n, show(seenCause, true))
		return nil, nil
	}
	decision := script.Decisions[n-1]
	if !matches(seenCause, decision.Cause, true) {
		w.problem("decide %d: cause %s [scenario.decision.mismatch]", n, show(seenCause, true))
	}
	if seen := mustJSON(s); decision.State != nil && !matches(seen, decision.State, true) {
		w.problem("decide %d: state %s [scenario.decision.mismatch]", n, show(seen, true))
	}
	if decision.Throws != nil {
		return nil, errors.New(*decision.Throws)
	}
	commands := make([]json.RawMessage, len(decision.Commands))
	for i, raw := range decision.Commands {
		c, err := expanded(raw)
		if err != nil {
			return nil, err
		}
		commands[i] = c.JSON
	}
	return executor.ParseCommands(commands)
}
