// Package scenario plays the protocol's executor scenarios on this spike's
// executor: each is a log to start from, a scripted director, scripted
// driven ports and lease, and steps that move the world. It answers what
// the executor did, for the protocol's runner to compare.
package scenario

import (
	"bytes"
	"encoding/json"

	"intx/event"
)

// RunID is every scenario's run.
const RunID = "run-1"

// World is a scenario as a testee is given it, without what it expects.
type World struct {
	Clock      string                  `json:"clock"`
	LeaseTTLMs int64                   `json:"leaseTtlMs"`
	Log        []Entry                 `json:"log"`
	Director   ScriptedDirector        `json:"director"`
	Blobs      *map[string]string      `json:"blobs"`
	Executors  map[string]ExecutorSpec `json:"executors"`
	Calls      map[string]Scripts      `json:"calls"`
	Steps      []Step                  `json:"steps"`
}

// Seen is what the executors did.
type Seen struct {
	Results  []any            `json:"results"`
	Log      []map[string]any `json:"log"`
	Calls    []map[string]any `json:"calls"`
	Releases []map[string]any `json:"releases"`
	Inbox    []string         `json:"inbox"`
	Order    []string         `json:"order"`
	Problems []string         `json:"problems"`
}

// Entry is an event as a scenario writes it: the envelope's actor and
// blobs, and the seq of the event its causationId names as cause; the rest
// of the envelope is filled by rule. V is the format it is read back in.
type Entry struct {
	Seq   int64           `json:"seq"`
	At    string          `json:"at"`
	V     int             `json:"v"`
	Kind  string          `json:"kind"`
	Actor event.Actor     `json:"actor"`
	Cause int64           `json:"cause"`
	Data  json.RawMessage `json:"data"`
	Blobs json.RawMessage `json:"blobs"`
}

// ScriptedDirector is one director, its decisions taken one per decide
// call, in order, whichever executor calls. Modules names those it carries.
type ScriptedDirector struct {
	Ref       string     `json:"ref"`
	Hash      string     `json:"hash"`
	Decisions []Decision `json:"decisions"`
	Modules   []string   `json:"modules"`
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
// directors resolve nothing; Hash: its director's hash; Previous: earlier
// hashes it still holds; Ports: the driven ports it is given, every one
// when nil; Adapters: by module, the ops it serves.
type ExecutorSpec struct {
	Resolves       *bool                    `json:"resolves"`
	Hash           string                   `json:"hash"`
	Previous       []string                 `json:"previous"`
	FailUnresolved bool                     `json:"failUnresolved"`
	Ports          *[]string                `json:"ports"`
	Adapters       map[string]AdapterScript `json:"adapters"`
}

// AdapterScript is the ops an adapter serves, or with All every one.
type AdapterScript struct {
	All bool
	Ops []string
}

func (a *AdapterScript) UnmarshalJSON(b []byte) error {
	if json.Unmarshal(b, &a.All) == nil {
		return nil
	}
	return json.Unmarshal(b, &a.Ops)
}

// Script is how one call of an intent is answered: Answer, a PortResult,
// at the next rest, or with Held only at the step that answers it; Throws,
// the op failing with that message, at the next rest; or Hang, never. Deaf
// goes on past its abort; Reads is a blob read before it answers.
type Script struct {
	Answer *struct {
		OK     bool            `json:"ok"`
		Output json.RawMessage `json:"output"`
		Error  *event.Failure  `json:"error"`
	} `json:"answer"`
	Held   bool            `json:"held"`
	Deaf   bool            `json:"deaf"`
	Reads  json.RawMessage `json:"reads"`
	Throws *string         `json:"throws"`
	Hang   bool            `json:"hang"`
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

// Step is one of: Run, run on that executor and not awaited; Push, an
// input pushed to the run's inbox; Answer, the earliest held call of that
// intent answered; Expire, the lease let go of its holder; Fault, how ops
// of the stores answer from then on; Wait, that many milliseconds passed;
// Await, that executor's last run waited for; Stop, that executor stopped.
type Step struct {
	Run    string                     `json:"run"`
	Push   json.RawMessage            `json:"push"`
	Answer string                     `json:"answer"`
	Expire bool                       `json:"expire"`
	Fault  map[string]json.RawMessage `json:"fault"`
	Wait   int64                      `json:"wait"`
	Await  string                     `json:"await"`
	Stop   string                     `json:"stop"`
}
