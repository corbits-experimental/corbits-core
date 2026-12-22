package node

import (
	"slices"

	"intx/event"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// QueuedRead is the most inputs a removal reads of a run's inbox.
const QueuedRead = 1000

// RemoveFacts are what a removal read of a run under its lease: its whole
// log when it was held, and for a deleted run what head its store gives.
type RemoveFacts struct {
	RunID     string
	Lease     LeaseAnswer
	Events    []event.Event
	Head      int64
	Principal string
	// Over is the most bytes a value stays in its event at on this node.
	Over int
	// Queued is what the run's inbox holds.
	Queued []port.NewInput
}

func ended(events []event.Event) bool { return state.Fold(nil, events).Ended() }

func (f RemoveFacts) unheld() *event.Failure {
	switch {
	case f.Lease.Busy:
		return runBusy(f.RunID)
	case f.Lease.Retired:
		return runDeleted(f.RunID)
	case len(f.Events) == 0:
		return noSuchRun(f.RunID)
	}
	return nil
}

func erasure(values []event.ValueRef, principal string) Draft {
	return draftOf(event.KindValuesErased, event.ValuesErasedData{Values: values, Principal: principal}, nil)
}

func (f RemoveFacts) record(values []event.ValueRef) *Append[Removed] {
	return &Append[Removed]{
		ExpectedSeq: int64(len(f.Events)),
		Events:      []Draft{erasure(values, f.Principal)},
		Refused:     runBusy(f.RunID), Conflict: runBusy(f.RunID),
	}
}

// inline are the values an event itself holds, which nothing can erase.
func inline(events []event.Event) []event.Position {
	var found []event.Position
	for _, e := range payload.All(events) {
		spilled := payload.ValueEntries(e)
		kind, _ := e["kind"].(string)
		for _, path := range payload.Paths(kind, e["data"]) {
			inBlob := slices.ContainsFunc(spilled, func(b event.BlobEntry) bool { return b.Path == path })
			if !inBlob && !payload.IsNone(payload.At(e["data"], path)) {
				found = append(found, event.Position{Seq: payload.SeqOf(e), Path: path})
			}
		}
	}
	return found
}

// EraseRun decides an erasure of everything an ended run said. A run whose
// last event is that record already was stopped before its stores were
// done, and they are closed again.
func EraseRun(f RemoveFacts) Verdict[Removed] {
	if refused := f.unheld(); refused != nil {
		return Verdict[Removed]{Answer: refused}
	}
	if !ended(f.Events) {
		return Verdict[Removed]{Answer: runLive(f.RunID)}
	}
	last, ok := f.Events[len(f.Events)-1].Data.(event.ValuesErasedData)
	if ok && last.Values == nil {
		return Verdict[Removed]{Reconcile: ops(closeInbox, closeBlobs)}
	}
	if held := inline(f.Events); len(held) > 0 {
		return Verdict[Removed]{Answer: refuse("values-inline",
			"run %s holds %d values in its events, which are never changed, the first at seq %d %s: this node keeps values of up to %d bytes in their events; delete the run instead, or run a node that spills every value of a run",
			f.RunID, len(held), held[0].Seq, held[0].Path, f.Over)}
	}
	return Verdict[Removed]{Before: ops(closeInbox, closeBlobs), Append: f.record(nil)}
}

// DeleteRun decides a deletion of an ended run, its lease retired first so
// nothing takes it again. One retired already is a deletion stopped short.
func DeleteRun(f RemoveFacts) Verdict[Removed] {
	stores := []string{closeInbox, closeBlobs, deleteLog}
	switch {
	case f.Lease.Busy:
		return Verdict[Removed]{Answer: runBusy(f.RunID)}
	case f.Lease.Retired && f.Head == 0:
		return Verdict[Removed]{Answer: noSuchRun(f.RunID)}
	case f.Lease.Retired:
		return Verdict[Removed]{Reconcile: ops(stores...)}
	case len(f.Events) == 0:
		return Verdict[Removed]{Answer: noSuchRun(f.RunID), Reconcile: ops(deleteBlobs, deleteInbox)}
	case !ended(f.Events):
		return Verdict[Removed]{Answer: runLive(f.RunID)}
	}
	return Verdict[Removed]{Reconcile: ops(append([]string{retireLease}, stores...)...)}
}

// EraseUnnamed decides a deletion of every blob that no event of a run, and
// no input queued for it, names.
func EraseUnnamed(f RemoveFacts) Verdict[Removed] {
	if refused := f.unheld(); refused != nil {
		return Verdict[Removed]{Answer: refused}
	}
	// An inbox that answers all it was asked for may hold more.
	if len(f.Queued) >= QueuedRead {
		return Verdict[Removed]{Answer: runBusy(f.RunID)}
	}
	except := []string{}
	name := func(entries []event.BlobEntry) {
		for _, b := range entries {
			if !slices.Contains(except, b.Blob) {
				except = append(except, b.Blob)
			}
		}
	}
	for _, e := range f.Events {
		name(e.Blobs)
	}
	for _, in := range f.Queued {
		name(payload.Entries(payload.Listing(payload.OfInput(in))))
	}
	return Verdict[Removed]{Reconcile: []Reconcile{{Op: deleteBlobs, Except: &except}}}
}
