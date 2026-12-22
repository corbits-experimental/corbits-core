// Package door judges a call an executor makes on a node's ports: whether
// its credential reaches the run, and whether the executor holds what it
// writes to.
package door

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"intx/event"
	"intx/name"
	"intx/schema"
)

// Credential is what a node knows an executor by.
type Credential struct {
	ID     string            `json:"id"`
	Serves []string          `json:"serves"`
	Spawns *[]string         `json:"spawns"`
	Pools  []string          `json:"pools"`
	Scope  map[string]string `json:"scope"`
}

// Run is what of a run decides who reaches it.
type Run struct {
	DirectorRef string            `json:"directorRef"`
	Pool        string            `json:"pool"`
	Labels      map[string]string `json:"labels"`
	Head        int64             `json:"head"`
}

// Holder is who holds a run's lease.
type Holder struct {
	ExecutorID string `json:"executorId"`
	Lease      int64  `json:"lease"`
}

// Facts are what the node read of the run a call names: nil for a run with
// no log and a lease nobody holds. Inbox is what the run's inbox holds.
type Facts struct {
	Run    *Run    `json:"run"`
	Holder *Holder `json:"holder"`
	Inbox  []Item  `json:"inbox"`
}

// Item is an event of an append, or an input of an inbox, as written.
type Item struct {
	ID    string          `json:"id"`
	Kind  string          `json:"kind"`
	Actor event.Actor     `json:"actor"`
	Data  json.RawMessage `json:"data"`
	Blobs json.RawMessage `json:"blobs"`
	Prev  json.RawMessage `json:"prev"`
	Proof json.RawMessage `json:"proof"`
}

func (i Item) inputID() string {
	var d struct {
		InputID string `json:"inputId"`
	}
	_ = json.Unmarshal(i.Data, &d)
	return d.InputID
}

// Call is an operation and the fields of its request a door reads.
type Call struct {
	Operation string `json:"operation"`
	Body      struct {
		RunID       string `json:"runId"`
		ExecutorID  string `json:"executorId"`
		Lease       *int64 `json:"lease"`
		Retire      bool   `json:"retire"`
		ExpectedSeq int64  `json:"expectedSeq"`
		Events      []Item `json:"events"`
	} `json:"body"`
}

// Refusal is the status and body a refused call is answered with.
type Refusal struct {
	Status int
	Error  string
	Detail string
}

func refuse(status int, code, format string, args ...any) *Refusal {
	return &Refusal{status, code, fmt.Sprintf(format, args...)}
}

func forbidden(format string, args ...any) *Refusal { return refuse(403, "forbidden", format, args...) }

func covers(patterns []string, ref string) bool {
	return slices.ContainsFunc(patterns, func(p string) bool { return name.MatchName(p, ref) })
}

// reaches says whether a credential reaches a run. A run with no log is
// reached only by one that reaches every run.
func (c Credential) reaches(r *Run) bool {
	if r == nil {
		return slices.Contains(c.Serves, "*") && c.Scope == nil
	}
	for key, value := range c.Scope {
		if got, ok := r.Labels[key]; !ok || got != value {
			return false
		}
	}
	return covers(c.Serves, r.DirectorRef) && (r.Pool == "" || slices.Contains(c.Pools, r.Pool))
}

func (c Credential) maySpawn(ref string) bool {
	if c.Spawns != nil {
		return covers(*c.Spawns, ref)
	}
	return slices.Contains(c.Serves, "*")
}

// Judge refuses a call, or answers nil for one to carry out.
func Judge(c Credential, call Call, f Facts) *Refusal {
	if strings.HasPrefix(call.Operation, "work.") {
		return nil
	}
	b := call.Body
	if !c.reaches(f.Run) {
		return refuse(404, "no such run", "no such run %s", b.RunID)
	}
	switch call.Operation {
	case "lease.acquire":
		if b.ExecutorID != c.ID {
			return refuse(403, "not-this-executor", "executor %s acquires as %s: a credential acquires as its own id", c.ID, b.ExecutorID)
		}
		return nil
	case "lease.release":
		if b.Retire {
			return forbidden("an executor retires no lease: an operator erases or deletes an ended run")
		}
		return held(c.ID, b.RunID, f.Holder, b.Lease)
	case "lease.renew":
		return held(c.ID, b.RunID, f.Holder, b.Lease)
	case "log-store.append":
		return appends(c, call, f)
	case "inbox.pull", "inbox.ack", "blobs.put":
		return held(c.ID, b.RunID, f.Holder, nil)
	}
	return nil
}

func held(id, runID string, h *Holder, lease *int64) *Refusal {
	if h != nil && h.ExecutorID == id && (lease == nil || h.Lease == *lease) {
		return nil
	}
	return refuse(409, "lease lost", "run %s is not held by executor %s under that lease: acquire it first", runID, id)
}

func appends(c Credential, call Call, f Facts) *Refusal {
	b := call.Body
	if b.ExpectedSeq == 0 && len(b.Events) > 0 {
		return forbidden("an executor starts no run: an operator starts it")
	}
	lease := int64(0)
	if b.Lease != nil {
		lease = *b.Lease
	}
	for i, e := range b.Events {
		if r := own(c.ID, lease, e); r != nil {
			r.Detail = fmt.Sprintf("events[%d] (%s): %s", i, e.Kind, r.Detail)
			return r
		}
	}
	if r := held(c.ID, b.RunID, f.Holder, &lease); r != nil {
		return r
	}
	head := int64(0)
	if f.Run != nil {
		head = f.Run.Head
	}
	switch {
	// A retry of an append already in place writes nothing new.
	case len(b.Events) == 0 || b.ExpectedSeq < head:
		return nil
	case b.ExpectedSeq > head:
		return refuse(409, "sequence conflict", "run %s is at seq %d, and the append expects %d", b.RunID, head, b.ExpectedSeq)
	}
	for i, e := range b.Events {
		if r := writes(c, e, f.Inbox); r != nil {
			r.Detail = fmt.Sprintf("events[%d] (%s): %s", i, e.Kind, r.Detail)
			return r
		}
	}
	return nil
}

// own refuses an event only the node writes, or one that does not say it is
// this executor's under this lease.
func own(id string, lease int64, e Item) *Refusal {
	var d struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(e.Data, &d)
	switch {
	case e.Kind == event.KindValuesErased:
		return forbidden("the node records an erasure, which an operator orders")
	case e.Kind == event.KindRunFailed && event.UnservedCode(d.Error.Code):
		return forbidden("the node alone gives a run the code %s", d.Error.Code)
	case e.Prev != nil || e.Proof != nil:
		return forbidden("the node seals its logs: send events without prev or proof")
	case e.Actor.ExecutorID != id:
		return refuse(403, "not-this-executor", "it names executor %s: executor %s appends as itself", e.Actor.ExecutorID, id)
	case strings.HasPrefix(e.ID, event.NodeIDs):
		return refuse(400, "bad request", "an id beginning %s is the node's to mint", event.NodeIDs)
	case e.Actor.Lease != lease:
		return forbidden("it names lease %d, and the append lease %d", e.Actor.Lease, lease)
	}
	return nil
}

// writes refuses a child the credential may not start and an input the
// run's inbox does not hold as it is written.
func writes(c Credential, e Item, inbox []Item) *Refusal {
	if e.Kind == event.KindChildSpawned {
		var d event.ChildSpawnedData
		if json.Unmarshal(e.Data, &d) != nil || !c.maySpawn(d.DirectorRef) {
			return forbidden("executor %s may not spawn %s", c.ID, d.DirectorRef)
		}
		return nil
	}
	if event.Classify(e.Kind).Class != event.ClassInput {
		return nil
	}
	kind := e.Kind
	if kind == event.KindInputRefused {
		var d event.InputRefusedData
		_ = json.Unmarshal(e.Data, &d)
		kind = d.Of
	}
	at := slices.IndexFunc(inbox, func(i Item) bool { return i.Kind == kind && i.inputID() == e.inputID() })
	if at < 0 {
		return forbidden("the run's inbox does not hold input %s: append an input as it was pulled", e.inputID())
	}
	if e.Kind == event.KindInputRefused || sameInput(e, inbox[at]) {
		return nil
	}
	return forbidden("it is not input %s as the run's inbox holds it: append an input as it was pulled", e.inputID())
}

func sameInput(a, b Item) bool {
	list := func(raw json.RawMessage) json.RawMessage {
		if raw == nil {
			return json.RawMessage("[]")
		}
		return raw
	}
	return schema.EqualJSON(a.Data, b.Data) && schema.EqualJSON(list(a.Blobs), list(b.Blobs))
}
