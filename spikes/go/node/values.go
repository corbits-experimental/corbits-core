package node

import (
	"fmt"
	"slices"
	"strings"

	"intx/event"
	"intx/held"
	"intx/payload"
	"intx/port"
)

// erasing is an erasure of values worked out: the blobs that hold the
// values named by position, and the bytes it takes.
type erasing struct {
	positions  []event.Position
	ids, bytes []string
	live       bool
}

func where(at event.Position) string { return fmt.Sprintf("seq %d %s", at.Seq, at.Path) }

// planValues finds what an erasure of refs takes, or says why it may not.
func planValues(f RemoveFacts, refs []event.ValueRef) (erasing, *event.Failure) {
	if refused := f.unheld(); refused != nil {
		return erasing{}, refused
	}
	plan := erasing{live: !ended(f.Events)}
	var named []string
	for _, ref := range refs {
		if at, ok := ref.Position(); ok {
			plan.positions = append(plan.positions, at)
		} else {
			named = append(named, ref.Blob)
		}
	}
	for _, at := range plan.positions {
		blob, refused := spilledAt(f, at)
		if refused != nil {
			return erasing{}, refused
		}
		plan.ids = append(plan.ids, blob)
	}
	if refused := unlisted(f, named); refused != nil {
		return erasing{}, refused
	}
	for _, blob := range append(listedAt(f.Events, plan.positions), named...) {
		if !slices.Contains(plan.bytes, blob) {
			plan.bytes = append(plan.bytes, blob)
		}
	}
	if !plan.live {
		return plan, nil
	}
	return plan, inUse(f, plan)
}

// eventAt is the event at a seq, or nil past either end of the log.
func eventAt(events []event.Event, seq int64) *event.Event {
	if seq < 1 || seq > int64(len(events)) {
		return nil
	}
	return &events[seq-1]
}

// spilledAt is the blob that holds the value at a position.
func spilledAt(f RemoveFacts, at event.Position) (string, *event.Failure) {
	e := eventAt(f.Events, at.Seq)
	bytes := "bytes are erasable by their blob, { blob }, at any threshold"
	if e != nil {
		for _, b := range e.Blobs {
			switch {
			case b.Path != at.Path:
			case b.MediaType == "":
				return b.Blob, nil
			default:
				bytes = fmt.Sprintf("the bytes it lists are erasable by their blob, %s", b.Blob)
			}
		}
	}
	if e == nil || !slices.Contains(payload.Paths(e.Kind, payload.Of(*e)["data"]), at.Path) {
		return "", refuse("invalid-request", "%s is not a value of run %s", where(at), f.RunID)
	}
	return "", refuse("invalid-request",
		"%s is in its event, not in a blob, and an event is never changed: this node keeps values of up to %d bytes in their events; a node whose values must be erasable spills them all (spill: { over: 0 }); %s",
		where(at), f.Over, bytes)
}

// unlisted refuses a blob the run's events do not list as bytes.
func unlisted(f RemoveFacts, blobs []string) *event.Failure {
	for _, blob := range blobs {
		listed := false
		for _, e := range f.Events {
			for _, b := range e.Blobs {
				if b.Blob == blob && b.MediaType == "" {
					return refuse("invalid-request",
						"blob %s holds a value run %s spilled, not bytes: erase the value by its position, { seq, path }", blob, f.RunID)
				}
				listed = listed || b.Blob == blob
			}
		}
		if !listed {
			return refuse("invalid-request", "no event of run %s lists blob %s as bytes", f.RunID, blob)
		}
	}
	return nil
}

// listedAt are the bytes the values at positions list.
func listedAt(events []event.Event, positions []event.Position) []string {
	var blobs []string
	for _, at := range positions {
		if e := eventAt(events, at.Seq); e != nil {
			for _, b := range e.Blobs {
				if b.MediaType != "" && b.Path == at.Path {
					blobs = append(blobs, b.Blob)
				}
			}
		}
	}
	return blobs
}

// inUse refuses an erasure of what a live run's state still holds: a value
// named, or another value that lists bytes the erasure takes.
func inUse(f RemoveFacts, plan erasing) *event.Failure {
	values := slices.Clone(plan.positions)
	for _, e := range f.Events {
		for _, b := range e.Blobs {
			at := event.Position{Seq: e.Seq, Path: b.Path}
			if b.MediaType != "" && slices.Contains(plan.bytes, b.Blob) && !slices.Contains(values, at) {
				values = append(values, at)
			}
		}
	}
	kept, err := held.Values(nil, f.Events, values)
	if err != nil {
		return refuse("value-in-use", "run %s's state cannot be read: %v", f.RunID, err)
	}
	if len(kept) == 0 {
		return nil
	}
	what := make([]string, len(kept))
	for i, at := range kept {
		what[i] = where(at)
		if !slices.Contains(plan.positions, at) {
			what[i] += " (listing bytes erased with it)"
		}
	}
	return refuse("value-in-use",
		"run %s has not ended and its state holds %s: a turn is held until a turn.compacted covers it, an intent's input until its outcome, a gate's request until the gate clears, and the trigger and a workflow's or a module's values until the run ends",
		f.RunID, strings.Join(what, ", "))
}

// needsQueue says whether an erasure must know what the run's inbox holds.
func needsQueue(f RemoveFacts, refs []event.ValueRef) bool {
	plan, refused := planValues(f, refs)
	return refused == nil && plan.live && len(plan.bytes) > 0
}

// queuedNaming is a blob of blobs an input queued for the run names.
func queuedNaming(queued []port.NewInput, blobs []string) string {
	for _, in := range queued {
		for _, b := range payload.Entries(payload.Listing(payload.OfInput(in))) {
			if b.MediaType != "" && slices.Contains(blobs, b.Blob) {
				return b.Blob
			}
		}
	}
	return ""
}

// EraseValues decides an erasure of the values refs name: recorded first,
// then their blobs deleted. Those erased before are only deleted again.
func EraseValues(f RemoveFacts, refs []event.ValueRef) Verdict[Removed] {
	plan, refused := planValues(f, refs)
	if refused != nil {
		return Verdict[Removed]{Answer: refused}
	}
	if blob := queuedNaming(f.Queued, plan.bytes); plan.live && blob != "" {
		return Verdict[Removed]{Answer: refuse("value-in-use",
			"run %s has not ended and an input queued for it names blob %s, bytes the erasure takes: erase once the run has taken the input", f.RunID, blob)}
	}
	erased := payload.ErasedBy(payload.All(f.Events))
	var fresh []event.ValueRef
	for _, at := range plan.positions {
		if !erased.Is(at.Seq, at.Path) {
			fresh = append(fresh, at.Ref())
		}
	}
	for _, blob := range plan.bytes {
		if erased.Through == 0 && !erased.Blobs[blob] {
			fresh = append(fresh, event.ValueRef{Blob: blob})
		}
	}
	ids := slices.Concat([]string{}, plan.ids, plan.bytes)
	v := Verdict[Removed]{Reconcile: []Reconcile{{Op: deleteBlobs, IDs: &ids}}}
	if len(fresh) > 0 {
		v.Append = f.record(fresh)
	}
	return v
}
