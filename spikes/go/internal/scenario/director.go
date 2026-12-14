package scenario

import (
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"intx/event"
	"intx/executor"
	"intx/state"
)

// director is the scenario's director as every executor holds it, its
// hash as each is told: one script of decisions, taken in order across
// them all.
type director struct {
	w      *world
	script ScriptedDirector
	mu     sync.Mutex
	taken  int
}

// of is the director under hash, the script's own when empty.
func (d *director) of(hash string) executor.Director {
	if hash == "" {
		hash = d.script.Hash
	}
	return hashed{d, hash}
}

// left counts the decisions never asked for.
func (d *director) left() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.script.Decisions) - d.taken
}

type hashed struct {
	d    *director
	hash string
}

func (h hashed) Ref() string  { return h.d.script.Ref }
func (h hashed) Hash() string { return h.hash }

// Decide takes the next decision, checks the cause and state it is given
// against the decision's patterns, and returns its commands or throws.
func (h hashed) Decide(s *state.Run, cause executor.Cause) ([]executor.Command, error) {
	h.d.mu.Lock()
	h.d.taken++
	n := h.d.taken
	h.d.mu.Unlock()
	seenCause, err := asJSON(cause)
	if err != nil {
		return nil, err
	}
	if n > len(h.d.script.Decisions) {
		h.d.w.problem("decide %d is not scripted: %s", n, show(seenCause, true))
		return nil, nil
	}
	decision := h.d.script.Decisions[n-1]
	if !matches(seenCause, decision.Cause, true) {
		h.d.w.problem("decide %d: cause %s", n, show(seenCause, true))
	}
	if decision.State != nil {
		seenState, err := asJSON(s)
		if err != nil {
			return nil, err
		}
		if !matches(seenState, decision.State, true) {
			h.d.w.problem("decide %d: state %s", n, show(seenState, true))
		}
	}
	if decision.Throws != nil {
		return nil, errors.New(*decision.Throws)
	}
	return commands(decision.Commands)
}

// command is a Command as JSON spells it.
type command struct {
	Type  string `json:"type"`
	Event *struct {
		Kind string          `json:"kind"`
		Data json.RawMessage `json:"data"`
	} `json:"event"`
	Port     string          `json:"port"`
	Op       string          `json:"op"`
	Input    json.RawMessage `json:"input"`
	IntentID string          `json:"intentId"`
	Output   *event.Ref      `json:"output"`
	Error    *event.Failure  `json:"error"`
}

func commands(raws []json.RawMessage) ([]executor.Command, error) {
	out := make([]executor.Command, len(raws))
	for i, raw := range raws {
		var c command
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, err
		}
		switch {
		case c.Type == "append" && c.Event != nil:
			out[i] = executor.Append{Decision: executor.NewDraft(c.Event.Kind, c.Event.Data)}
		case c.Type == "issue":
			out[i] = executor.Issue{Port: c.Port, Op: c.Op, Input: c.Input, IntentID: c.IntentID}
		case c.Type == "complete":
			out[i] = executor.Complete{Output: c.Output}
		case c.Type == "fail" && c.Error != nil:
			out[i] = executor.Fail{Error: *c.Error}
		default:
			return nil, fmt.Errorf("command %s is not one a director returns", raw)
		}
	}
	return out, nil
}
