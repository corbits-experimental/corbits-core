package node

import (
	"encoding/json"
	"fmt"

	"intx/event"
)

// LeaseAnswer is how a node's acquire of a run's lease went: held under a
// number, or busy, or retired with the run deleted.
type LeaseAnswer struct {
	Held    int64 `json:"held,omitzero"`
	Busy    bool  `json:"busy,omitzero"`
	Retired bool  `json:"retired,omitzero"`
}

// Reconcile is a call on a store that makes it agree with the log, safe to
// make again.
type Reconcile struct {
	Op     string    `json:"op"`
	IDs    *[]string `json:"ids,omitzero"`
	Except *[]string `json:"except,omitzero"`
}

// The reconciling calls.
const (
	retireLease = "lease.retire"
	deleteBlobs = "blobs.delete"
	deleteInbox = "inbox.delete"
	closeInbox  = "inbox.close"
	closeBlobs  = "blobs.close"
	deleteLog   = "logStore.delete"
)

func ops(names ...string) []Reconcile {
	out := make([]Reconcile, len(names))
	for i, name := range names {
		out[i].Op = name
	}
	return out
}

// Draft is an event a node appends. One with no id is stamped when it is
// appended: its envelope is the node's to fill.
type Draft = event.Event

// Append is the append of a verdict: at ExpectedSeq, answered Refused when
// the store does not take it, or Conflict when the run has another head.
type Append[A any] struct {
	ExpectedSeq       int64
	Events            []Draft
	Refused, Conflict A
}

// Release is how a verdict's lease is let go.
type Release string

const (
	Finished Release = "finished"
	// Unfinished leaves the run listed as abandoned, for its executor.
	Unfinished Release = "unfinished"
	// UnfinishedIfLogged is Unfinished for a run that has a log by then.
	UnfinishedIfLogged Release = "if-logged"
)

// Verdict is what a node does about a run under its lease, decided from
// what it read: the calls before the append, the append, the calls after
// it, and the answer when all of them succeed.
type Verdict[A any] struct {
	Answer    A
	Before    []Reconcile
	Append    *Append[A]
	Reconcile []Reconcile
	Release   Release
}

// Removed is what an erase or a delete answers: nil once done.
type Removed = *event.Failure

func refuse(code, format string, args ...any) *event.Failure {
	return &event.Failure{Code: code, Message: fmt.Sprintf(format, args...)}
}

func runBusy(runID string) *event.Failure {
	return refuse("run-busy", "run %s is held by another executor", runID)
}

func runDeleted(runID string) *event.Failure {
	return refuse("run-deleted", "run %s was deleted, and its id is not used again", runID)
}

func noSuchRun(runID string) *event.Failure {
	return refuse("no-such-run", "no such run %s", runID)
}

func runLive(runID string) *event.Failure {
	return refuse("run-live", "run %s has not ended: cancel it first", runID)
}

// draftOf reads a raw input as the event that would record it.
func draftOf(kind string, data event.Data, blobs []event.BlobEntry) Draft {
	return Draft{Kind: kind, Data: data, Blobs: blobs}
}

// MarshalJSON writes an answer's verdict on its release as the protocol
// spells it.
func (r Release) MarshalJSON() ([]byte, error) {
	switch r {
	case UnfinishedIfLogged:
		return json.Marshal(map[string]string{"unfinished": string(r)})
	}
	return json.Marshal(map[string]bool{"unfinished": r == Unfinished})
}
