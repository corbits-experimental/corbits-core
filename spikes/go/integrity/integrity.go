// Package integrity chains a log's events, each to the one before it, and
// checks a chain a reader is handed.
package integrity

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"intx/event"
	"intx/jsonv"
	"intx/payload"
	"intx/port"
)

// Scheme is one way of linking and signing events.
type Scheme interface {
	ID() string
	// Seal answers events each with its prev, and its proof when the scheme
	// signs, the first linked to head or, with none, to the first link.
	Seal(ctx context.Context, head payload.Event, events []payload.Event) ([]payload.Event, error)
	// Verify answers each event's signer, "" for none, or the first event
	// that breaks the chain.
	Verify(ctx context.Context, events []payload.Event) (signers []string, broken *Broken, err error)
}

// Broken is the first event of a log that fails a check, and why.
type Broken struct {
	Seq    int64
	Reason string
}

// Content is what a link covers: the event without its proof, and without
// the seq its store gives it.
func Content(e payload.Event) payload.Event {
	out := payload.Event{}
	for key, value := range e {
		if key != "proof" && key != "seq" {
			out[key] = value
		}
	}
	return out
}

// Verify checks a whole log as stored: in order, in a format this reader
// knows, no value filled in, and chained by one of the schemes, each event
// signed by a trusted key when trusted is given.
func Verify(ctx context.Context, events []payload.Event, schemes []Scheme, trusted *[]string) (Scheme, []string, *Broken, error) {
	for i, e := range events {
		if payload.SeqOf(e) != int64(i+1) {
			return nil, nil, &Broken{int64(i + 1), "it is out of place"}, nil
		}
	}
	for _, e := range events {
		if e["v"] != json.Number(fmt.Sprint(event.Format)) {
			return nil, nil, &Broken{payload.SeqOf(e), (&event.UnsupportedFormat{Seq: payload.SeqOf(e), V: e["v"]}).Error()}, nil
		}
		if payload.Filled(e) {
			return nil, nil, &Broken{payload.SeqOf(e), "it holds a value its blobs name: verify a log as stored, then fill it"}, nil
		}
	}
	if len(events) == 0 {
		return nil, nil, &Broken{0, "the log is empty"}, nil
	}
	prev, ok := events[0]["prev"].(string)
	if !ok {
		return nil, nil, &Broken{1, "it carries no prev: the log is not chained"}, nil
	}
	tag := prev[:max(strings.IndexByte(prev, '-'), 0)]
	at := slices.IndexFunc(schemes, func(s Scheme) bool { return s.ID() == tag })
	if at < 0 {
		return nil, nil, &Broken{1, fmt.Sprintf("the log is chained with %q, not a scheme this reader knows", tag)}, nil
	}
	signers, broken, err := schemes[at].Verify(ctx, events)
	if err != nil || broken != nil {
		return nil, nil, broken, err
	}
	if trusted != nil {
		for i, key := range signers {
			if key == "" {
				return nil, nil, &Broken{int64(i + 1), "it is unsigned"}, nil
			}
			if !slices.Contains(*trusted, key) {
				return nil, nil, &Broken{int64(i + 1), "it is signed by a key not trusted"}, nil
			}
		}
	}
	return schemes[at], signers, nil, nil
}

// Log is the part of a log store the door needs. Its requests and events
// are JSON values, so the door hands on whatever it was given.
type Log interface {
	Append(ctx context.Context, req map[string]any) (port.AppendResult, error)
	ReadOne(ctx context.Context, runID string, seq int64) (payload.Event, error)
}

// Door seals every append on its way into a log store.
type Door struct {
	Store  Log
	Scheme Scheme
	// Check says whether a request is one the store would take; one that is
	// not goes to the store as it is, to be refused there.
	Check func(req map[string]any) bool
}

// Append seals a request's events after the event they follow, and appends
// them. Events that come with links or proofs of their own are refused.
func (d Door) Append(ctx context.Context, req map[string]any) (port.AppendResult, error) {
	given, _ := req["events"].([]any)
	if len(given) == 0 || !d.Check(req) {
		return d.Store.Append(ctx, req)
	}
	events := make([]payload.Event, len(given))
	for i, e := range given {
		events[i], _ = e.(map[string]any)
		if events[i]["prev"] != nil || events[i]["proof"] != nil {
			return port.AppendResult{Error: port.ChainBroken}, nil
		}
	}
	runID, _ := req["runId"].(string)
	n, _ := req["expectedSeq"].(json.Number)
	expected, _ := n.Int64()
	var head payload.Event
	if expected > 0 {
		var err error
		if head, err = d.Store.ReadOne(ctx, runID, expected); err != nil {
			return port.AppendResult{}, err
		}
		if head == nil {
			return d.behind(ctx, req)
		}
	}
	sealed, err := d.Scheme.Seal(ctx, head, events)
	if err != nil {
		return port.AppendResult{}, err
	}
	out := make([]any, len(sealed))
	for i, e := range sealed {
		out[i] = map[string]any(e)
	}
	return d.Store.Append(ctx, jsonvWith(req, "events", out))
}

// behind answers an append past the head: a stale lease first, as the
// store itself would.
func (d Door) behind(ctx context.Context, req map[string]any) (port.AppendResult, error) {
	fenced, err := d.Store.Append(ctx, map[string]any{"runId": req["runId"], "lease": req["lease"], "events": []any{}})
	if err != nil || !fenced.OK {
		return fenced, err
	}
	return port.AppendResult{Error: port.SequenceConflict}, nil
}

func jsonvWith(m map[string]any, key string, value any) map[string]any {
	return payload.With(m, "/"+key, value).(map[string]any)
}

// FNV is a scheme that links by 64-bit FNV-1a and signs nothing: it finds
// a mistake, never a forger, and stands in for one that does.
type FNV struct{}

const fnvTag = "fnv1a64"

func (FNV) ID() string { return fnvTag }

func link(e payload.Event) string {
	return fnvTag + "-" + event.Hash64(string(jsonv.Canonical(Content(e))))
}

func first(head payload.Event) string {
	if head == nil {
		return fnvTag + "-" + strings.Repeat("0", 16)
	}
	return link(head)
}

func (FNV) Seal(_ context.Context, head payload.Event, events []payload.Event) ([]payload.Event, error) {
	prev, out := first(head), make([]payload.Event, len(events))
	for i, e := range events {
		out[i] = linked(e, prev)
		prev = link(out[i])
	}
	return out, nil
}

// linked is an event with its prev, and no proof yet.
func linked(e payload.Event, prev string) payload.Event {
	out := payload.Event{}
	for key, value := range e {
		if key != "proof" {
			out[key] = value
		}
	}
	out["prev"] = prev
	return out
}

func (FNV) Verify(_ context.Context, events []payload.Event) ([]string, *Broken, error) {
	prev := first(nil)
	for i, e := range events {
		if e["prev"] != prev {
			return nil, &Broken{int64(i + 1), "its prev is not the link of the event before it"}, nil
		}
		if e["proof"] != nil {
			return nil, &Broken{int64(i + 1), "it carries a proof this scheme cannot check"}, nil
		}
		prev = link(e)
	}
	return make([]string, len(events)), nil, nil
}
