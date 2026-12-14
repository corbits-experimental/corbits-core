// Package scenario runs the protocol's executor scenarios against this spike's executor: each file under
// packages/protocol/src/conformance/scenarios/ is a log to start from, a
// scripted director, scripted driven ports and lease, steps that move the
// world, and the log the executor must leave.
package scenario

import (
	"bytes"
	"encoding/json"
	"fmt"

	"intx/event"
	"intx/internal/fixture"
)

// RunID is every scenario's run.
const RunID = "run-1"

// Scenario is one file, as written.
type Scenario struct {
	ID         string                  `json:"id"`
	Rule       string                  `json:"rule"`
	Section    string                  `json:"section"`
	Clock      string                  `json:"clock"`
	LeaseTTLMs int64                   `json:"leaseTtlMs"`
	Log        []Entry                 `json:"log"`
	Director   ScriptedDirector        `json:"director"`
	Executors  map[string]ExecutorSpec `json:"executors"`
	Calls      map[string]Scripts      `json:"calls"`
	Steps      []Step                  `json:"steps"`
	Expect     Expect                  `json:"expect"`
}

// Entry is an event as a scenario writes it: the envelope's actor, and
// the seq of the event its causationId names as cause; the rest of the
// envelope is filled by rule.
type Entry struct {
	Seq   int64           `json:"seq"`
	Kind  string          `json:"kind"`
	Actor event.Actor     `json:"actor"`
	Cause int64           `json:"cause,omitzero"`
	Data  json.RawMessage `json:"data"`
}

// ScriptedDirector is one director, its decisions taken one per decide
// call, in order, whichever executor calls.
type ScriptedDirector struct {
	Ref       string     `json:"ref"`
	Hash      string     `json:"hash"`
	Decisions []Decision `json:"decisions"`
}

// Decision is what one decide call is given, as patterns, and what it
// returns or throws.
type Decision struct {
	Cause    any               `json:"cause"`
	State    any               `json:"state"`
	Commands []json.RawMessage `json:"commands"`
	Throws   *string           `json:"throws"`
}

// ExecutorSpec is an executor made on first use. Resolves false: its
// directors resolve nothing; Hash: its director's hash; Ports: the driven
// ports it is given, every one when nil.
type ExecutorSpec struct {
	Resolves       *bool     `json:"resolves"`
	Hash           string    `json:"hash"`
	FailUnresolved bool      `json:"failUnresolved"`
	Ports          *[]string `json:"ports"`
}

// Script is how one call of an intent is answered: Answer, a PortResult,
// at the next rest, or with Held only at the step that answers it; Throws,
// the op failing with that message, at the next rest; or Hang, never.
type Script struct {
	Answer *event.PortResult `json:"answer"`
	Held   bool              `json:"held"`
	Throws *string           `json:"throws"`
	Hang   bool              `json:"hang"`
}

// Scripts are the answers to an intent's calls, the n-th call answered by
// the n-th; a file writes one alone as an object.
type Scripts []Script

func (s *Scripts) UnmarshalJSON(b []byte) error {
	if b = bytes.TrimSpace(b); len(b) > 0 && b[0] == '[' {
		return json.Unmarshal(b, (*[]Script)(s))
	}
	var one Script
	if err := json.Unmarshal(b, &one); err != nil {
		return err
	}
	*s = Scripts{one}
	return nil
}

// Step is one of: Run, run on that executor and not awaited, returning
// Result; Push, an input pushed to the run's inbox; Answer, the earliest
// held call of that intent answered; Expire, the lease let go of its
// holder; Await, that executor's last run waited for; Stop, that
// executor stopped.
type Step struct {
	Run    string          `json:"run"`
	Result any             `json:"result"`
	Push   json.RawMessage `json:"push"`
	Answer string          `json:"answer"`
	Expire bool            `json:"expire"`
	Await  string          `json:"await"`
	Stop   string          `json:"stop"`
}

// Expect is what the executor must leave: the events appended after the
// starting log, and when given every driven call, every release and the
// input ids still queued. Each is compared as JSON, with matchers.
type Expect struct {
	Log      []any `json:"log"`
	Calls    []any `json:"calls"`
	Releases []any `json:"releases"`
	Inbox    []any `json:"inbox"`
}

// Load reads the scenario of an id from the conformance folder.
func Load(id string) (Scenario, error) {
	raw, err := fixture.Scenario(id)
	if err != nil {
		return Scenario{}, err
	}
	var s Scenario
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	dec.UseNumber()
	if err := dec.Decode(&s); err != nil {
		return Scenario{}, fmt.Errorf("scenario %s: %w", id, err)
	}
	return s, nil
}
