package node

import (
	"context"
	"fmt"
	"strings"

	"intx/event"
	"intx/payload"
	"intx/port"
)

// cuttable says whether a log may be cut after the event at seq: never
// inside a batch, whose first event is an input, an outcome or an erasure.
func cuttable(events []event.Event, seq int) bool {
	if seq == 1 || seq == len(events) {
		return true
	}
	next := events[seq]
	class := next.Class()
	return class == event.ClassInput || class == event.ClassOutcome || next.Kind == event.KindValuesErased
}

// PrefixOf is the part of a run's log a fork through seq copies.
func PrefixOf(events []event.Event, from string, through int64) ([]event.Event, *event.Failure) {
	if through < 1 || through > int64(len(events)) {
		return nil, refuse("not-found", "run %s has no event at seq %d", from, through)
	}
	at := int(through)
	if !cuttable(events, at) {
		var near []string
		for seq := at - 1; seq > 0; seq-- {
			if cuttable(events, seq) {
				near = append(near, fmt.Sprint(seq))
				break
			}
		}
		for seq := at + 1; seq <= len(events); seq++ {
			if cuttable(events, seq) {
				near = append(near, fmt.Sprint(seq))
				break
			}
		}
		return nil, refuse("invalid-request",
			"run %s cannot be cut through seq %d: the event after it belongs to the same batch; cut through %s", from, at, strings.Join(near, " or "))
	}
	return events[:at], nil
}

// GoneValue says which value of a prefix is erased, or in a blob sizes says
// the node does not hold, one size for each value a blob holds; or is empty.
func GoneValue(events, prefix []event.Event, sizes []*int64) string {
	erased, i := payload.ErasedBy(payload.All(events)), 0
	for _, e := range prefix {
		for _, b := range e.Blobs {
			if b.MediaType != "" {
				continue
			}
			if held := i < len(sizes) && sizes[i] != nil; !held || erased.Is(e.Seq, b.Path) {
				return fmt.Sprintf("run %s's value at seq %d %s is erased or not in the node's blob store: a run whose content was erased is not forked",
					e.RunID, e.Seq, b.Path)
			}
			i++
		}
	}
	return ""
}

// ForkRequest asks for a copy of From's log through seq Through, as a run
// named RunID, or by the node when it is empty.
type ForkRequest struct {
	From    string `json:"from"`
	Through int64  `json:"through"`
	RunID   string `json:"runId,omitzero"`
}

// Fork starts a run with a copy of another's first events, each blob they
// name copied under a name of its own. Asked again, it finds its copy.
func (n Node) Fork(ctx context.Context, req ForkRequest) (string, *event.Failure, error) {
	if refused := checkRunID(req.From); refused != nil {
		return "", refused, nil
	}
	events, err := n.read(ctx, req.From)
	if err != nil {
		return "", nil, err
	}
	if len(events) == 0 {
		return "", noSuchRun(req.From), nil
	}
	prefix, refused := PrefixOf(events, req.From, req.Through)
	if refused != nil {
		return "", refused, nil
	}
	runID := req.RunID
	if runID == "" {
		runID = n.IDs()
	}
	if refused := checkRunID(runID); refused != nil {
		return "", refused, nil
	}
	if runID == req.From {
		return "", refuse("invalid-request", "a fork of run %s needs an id of its own", runID), nil
	}
	gone, err := n.goneValue(ctx, events, prefix)
	if err != nil {
		return "", nil, err
	}
	if gone != "" {
		return "", refuse("not-found", "%s", gone), nil
	}
	first := func(ctx context.Context, _ int64, fresh bool) (*First, error) {
		copied, err := n.rehomed(ctx, prefix, req.From, runID, fresh)
		return &First{Events: copied}, err
	}
	result, err := n.appendFirst(ctx, runID, first, true)
	if err != nil {
		return "", nil, err
	}
	return runID, newRun(result, runID), nil
}

func (n Node) goneValue(ctx context.Context, events, prefix []event.Event) (string, error) {
	var ids []string
	for _, e := range payload.All(prefix) {
		for _, b := range payload.ValueEntries(e) {
			ids = append(ids, b.Blob)
		}
	}
	if len(ids) == 0 {
		return "", nil
	}
	var sizes []*int64
	if n.Stores.Blobs != nil {
		held, err := n.Stores.Blobs.Stat(ctx, port.StatBlobsRequest{RunID: events[0].RunID, IDs: ids})
		if err != nil {
			return "", err
		}
		sizes = held
	}
	return GoneValue(events, prefix, sizes), nil
}

// rehomed are events as another run's, whose blobs are copied into it only
// when it has no log: a log already there names its own copies.
func (n Node) rehomed(ctx context.Context, prefix []event.Event, from, to string, fresh bool) ([]event.Event, error) {
	names := map[string]string{}
	if fresh && n.Stores.Blobs != nil {
		var ids []string
		for _, e := range prefix {
			for _, b := range e.Blobs {
				ids = append(ids, b.Blob)
			}
		}
		copied, err := payload.Copy(ctx, n.Stores.Blobs, from, to, ids)
		if err != nil {
			return nil, err
		}
		names = copied
	}
	events := payload.All(prefix)
	for i, e := range events {
		events[i] = payload.Renamed(e, names)
	}
	out, err := payload.Parsed(events)
	for i := range out {
		out[i].RunID, out[i].Seq, out[i].Prev, out[i].Proof = to, 0, "", nil
	}
	return out, err
}

// newRun says why a run was not started, nil when it was.
func newRun(result StartResult, runID string) *event.Failure {
	switch result {
	case Started:
		return nil
	case Exists:
		return refuse("run-exists", "run %s already exists", runID)
	case Deleted:
		return refuse("run-deleted", "run %s was deleted: a run id is used once", runID)
	case TooLarge:
		return refuse(string(TooLarge), "run %s's run.started is over the %d bytes an event may be", runID, event.MaxEventBytes)
	case BlobNotHeld:
		return refuse(string(BlobNotHeld), "run %s's start names bytes the run does not hold at the size it states: put them into the run first", runID)
	}
	return runBusy(runID)
}
