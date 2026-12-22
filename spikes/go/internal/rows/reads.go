package rows

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"intx/event"
	"intx/held"
	"intx/internal/fixture"
	"intx/jsonv"
	"intx/module"
	"intx/payload"
	"intx/port"
	"intx/state"
	"intx/transition"
)

type foldGiven struct {
	Run   log       `json:"run"`
	From  *int      `json:"from"`
	Views *[]string `json:"views"`
}

func (r *Rows) foldViews(given foldGiven) (any, error) {
	events, err := given.Run.Parse(r.codec)
	if err != nil {
		return nil, err
	}
	s := state.Fold(nil, events)
	if given.From != nil {
		s = state.Fold(state.Fold(nil, events[:*given.From]), events[*given.From:])
	}
	if given.Views == nil {
		return s, nil
	}
	whole, err := jsonv.Of(s)
	if err != nil {
		return nil, err
	}
	views := map[string]any{}
	for _, view := range *given.Views {
		views[view] = payload.At(whole, "/"+view)
	}
	return views, nil
}

type readerGiven struct {
	Run    log    `json:"run"`
	Reader string `json:"reader"`
	Tree   []log  `json:"tree"`
	Queued bool   `json:"queued"`
}

func (r *Rows) reader(given readerGiven) (any, error) {
	events, tree, err := r.trees(given.Run, given.Tree)
	if err != nil {
		return nil, err
	}
	s := tree[0]
	switch given.Reader {
	case "answers":
		return state.Answers(events), nil
	case "childrenToLookUp":
		return s.ChildrenToLookUp(), nil
	case "isTerminal":
		return s.Ended(), nil
	case "lastReply":
		if reply, ok := s.LastReply(); ok {
			return reply, nil
		}
		return nil, nil
	case "openGates":
		return state.OpenGates(tree), nil
	case "parentOf":
		if link, ok := s.Parent(); ok {
			return link, nil
		}
		return nil, nil
	case "spawnOrder":
		return s.SpawnOrder(), nil
	case "toolResults":
		return s.ToolResults(), nil
	case "totalUsage":
		return s.TotalUsage(), nil
	case "treeUsage":
		return s.TreeUsage(), nil
	}
	return nil, fmt.Errorf("no reader %s", given.Reader)
}

func (r *Rows) report(given readerGiven) (any, error) {
	_, tree, err := r.trees(given.Run, given.Tree)
	if err != nil {
		return nil, err
	}
	report := tree[0].Report(tree, given.Queued)
	return struct {
		state.Report
		Settled bool `json:"settled"`
	}{report, state.Settled(report.Status, report.WaitingOn)}, nil
}

func (r *Rows) transition(given log) (any, error) {
	events, err := given.Parse(r.codec)
	if err != nil {
		return nil, err
	}
	s, last := state.New(), len(events)-1
	for i, e := range events {
		if err := transition.Validate(s, e); err != nil {
			if refusal, ok := errors.AsType[*transition.Refusal](err); ok && i == last {
				return refused(refusal.Rule.Code), nil
			}
			return nil, fmt.Errorf("event %d is refused: %w", e.Seq, err)
		}
		s.Apply(e)
	}
	return s, nil
}

type step struct {
	Seq   int64           `json:"seq"`
	Legal bool            `json:"legal"`
	State json.RawMessage `json:"state"`
}

func (r *Rows) replay(given struct {
	Events []json.RawMessage `json:"events"`
}) (any, error) {
	events, err := fixture.ParseAll(r.codec, given.Events)
	if err != nil {
		return nil, err
	}
	s, steps := state.New(), make([]step, len(events))
	for i, e := range events {
		legal := transition.Validate(s, e) == nil
		s.Apply(e)
		after, err := json.Marshal(s)
		if err != nil {
			return nil, err
		}
		steps[i] = step{e.Seq, legal, after}
	}
	return steps, nil
}

func (r *Rows) heldValues(given struct {
	Run     log              `json:"run"`
	Through *int             `json:"through"`
	Values  []event.Position `json:"values"`
}) (any, error) {
	events, err := given.Run.Parse(r.codec)
	if err != nil {
		return nil, err
	}
	if given.Through != nil {
		events = events[:*given.Through]
	}
	return held.Values(nil, events, given.Values)
}

// stored is a blob store of the stored bytes a row gives, by name.
type stored map[string]string

func (s stored) Get(_ context.Context, req port.GetBlobRequest) (*port.BlobBody, error) {
	text, ok := s[req.Blob]
	if !ok {
		return nil, nil
	}
	raw, err := hex.DecodeString(text)
	return &port.BlobBody{Size: int64(len(raw)), Bytes: bytes.NewReader(raw)}, err
}

func fill(raw json.RawMessage) (any, error) {
	var given struct {
		Blobs stored `json:"blobs"`
	}
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	v, err := jsonv.Decode(raw)
	if err != nil {
		return nil, err
	}
	events := eventsAt(v, "/events")
	filled, absent, err := payload.Fill(context.Background(), given.Blobs, "run-1", events, payload.ErasedBy(events))
	if err != nil {
		return map[string]bool{"threw": true}, nil
	}
	return map[string]any{"events": filled, "absent": absent}, nil
}

func eventsAt(v any, path string) []payload.Event {
	items, _ := payload.At(v, path).([]any)
	events := make([]payload.Event, len(items))
	for i, item := range items {
		events[i], _ = item.(map[string]any)
	}
	return events
}

// readRun reads a whole log, whose kinds the codec has not judged.
func (r *Rows) readRun(given struct {
	Events []json.RawMessage `json:"events"`
}) (any, error) {
	events := make([]event.Event, len(given.Events))
	for i, raw := range given.Events {
		e, err := r.codec.ParseEvent(raw)
		if err != nil {
			f, ok := event.ParseFailure(err, int64(i+1))
			if !ok {
				return nil, err
			}
			return map[string]any{"error": f}, nil
		}
		events[i] = e
	}
	if _, refused := module.ReadLog(nil, events); refused != nil {
		return map[string]any{"error": refused}, nil
	}
	return "read", nil
}

func (r *Rows) textOf(raw json.RawMessage) (any, error) {
	var turn event.Turn
	if r.codec.CheckValue("Turn", raw) == nil && json.Unmarshal(raw, &turn) == nil {
		return event.TextOf(turn.Content), nil
	}
	return event.ContentText(raw), nil
}

func (r *Rows) reads() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"run.fold":       on(r.foldViews),
		"run.reader":     on(r.reader),
		"run.report":     on(r.report),
		"run.transition": on(r.transition),
		"run.replay":     on(r.replay),
		"run.read":       on(r.readRun),
		"run.text-of":    r.textOf,
		"run.settled": total(func(given struct{ Status, WaitingOn string }) any {
			return state.Settled(given.Status, given.WaitingOn)
		}),
		"value.held":   on(r.heldValues),
		"reading.fill": fill,
		"value.positions": func(raw json.RawMessage) (any, error) {
			return valueOf(raw, func(v any) (any, error) {
				kind, _ := payload.At(v, "/kind").(string)
				return payload.Paths(kind, payload.At(v, "/data")), nil
			})
		},
		"event.parse": func(raw json.RawMessage) (any, error) {
			_, err := r.codec.ParseEvent(raw)
			if err == nil {
				return "accepted", nil
			}
			if f, ok := event.ParseFailure(err, 0); ok {
				return refused(f.Code), nil
			}
			return refused("shape"), nil
		},
		"event.issues": func(raw json.RawMessage) (any, error) {
			_, err := r.codec.ParseEvent(raw)
			if invalid, ok := errors.AsType[*event.Invalid](err); ok {
				return invalid.Issues, nil
			}
			if err != nil {
				return []string{err.Error()}, nil
			}
			return []string{}, nil
		},
		"event.kind": total(func(given struct{ Kind string }) any { return kindOf(given.Kind) }),
	}
}

func kindOf(kind string) any {
	switch k := event.Classify(kind); {
	case !k.Known:
		return map[string]string{"type": "unknown"}
	case k.Module == "":
		return map[string]any{"type": "kernel", "class": k.Class}
	default:
		return map[string]any{"type": "module", "class": k.Class, "module": k.Module, "name": k.Name + k.Op}
	}
}
