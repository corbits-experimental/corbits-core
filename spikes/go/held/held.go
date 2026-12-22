// Package held finds which values of a log the run's state still holds.
package held

import (
	"encoding/json"
	"fmt"
	"slices"

	"intx/event"
	"intx/jsonv"
	"intx/payload"
	"intx/state"
)

func mark(at event.Position) string { return fmt.Sprintf("held:%d:%s", at.Seq, at.Path) }

// standIn is a value of value's kind that holds a mark.
func standIn(kind string, value any, mark string) any {
	switch value.(type) {
	case string:
		return mark
	case []any:
		if kind == event.KindTurnCompacted {
			// A summary's items are turns, so its mark is a turn's text.
			block := map[string]any{"type": "text", "text": mark}
			return []any{map[string]any{"role": "user", "content": []any{block}, "at": ""}}
		}
		return []any{mark}
	}
	return map[string]any{mark: true}
}

func find(v any, wanted, found map[string]bool) {
	switch v := v.(type) {
	case string:
		found[v] = found[v] || wanted[v]
	case []any:
		for _, item := range v {
			find(item, wanted, found)
		}
	case map[string]any:
		for key, item := range v {
			found[key] = found[key] || wanted[key]
			find(item, wanted, found)
		}
	}
}

// Values are those of values the state of a log holds: each is put a mark
// in place of, the log folded on from, and the marks looked for. A module's
// values are its own state's to keep, so each counts as held.
func Values(from *state.Run, events []event.Event, values []event.Position) ([]event.Position, error) {
	marked, module := slices.Clone(events), map[event.Position]bool{}
	for i, e := range marked {
		var data any
		for _, at := range values {
			if at.Seq != e.Seq {
				continue
			}
			if event.Classify(e.Kind).Module != "" {
				module[at] = true
				continue
			}
			if data == nil {
				of, err := jsonv.Of(e.Data)
				if err != nil {
					return nil, err
				}
				data = of
			}
			data = payload.With(data, at.Path, standIn(e.Kind, payload.At(data, at.Path), mark(at)))
		}
		if data == nil {
			continue
		}
		d, err := event.DecodeData(e.Kind, jsonv.Canonical(data))
		if err != nil {
			return nil, err
		}
		marked[i].Data = d
	}
	wanted, found := map[string]bool{}, map[string]bool{}
	for _, at := range values {
		wanted[mark(at)] = true
	}
	folded, err := json.Marshal(state.Fold(from, marked))
	if err != nil {
		return nil, err
	}
	view, err := jsonv.Decode(folded)
	if err != nil {
		return nil, err
	}
	find(view, wanted, found)
	kept := []event.Position{}
	for _, at := range values {
		if module[at] || found[mark(at)] {
			kept = append(kept, at)
		}
	}
	return kept, nil
}
