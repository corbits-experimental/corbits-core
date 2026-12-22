package payload

import (
	"encoding/json"

	"intx/event"
	"intx/jsonv"
	"intx/port"
)

// Erased is what the erasures of a log took: every value through a seq,
// values named by position, and bytes named by their blob.
type Erased struct {
	Through int64
	named   map[event.Position]bool
	Blobs   map[string]bool
}

// ErasedBy reads the erasures events record.
func ErasedBy(events []Event) Erased {
	erased := Erased{named: map[event.Position]bool{}, Blobs: map[string]bool{}}
	for _, e := range events {
		seq := SeqOf(e)
		if kindOf(e) != event.KindValuesErased || seq == 0 {
			continue
		}
		var d event.ValuesErasedData
		if jsonv.Into(e["data"], &d) != nil {
			continue
		}
		if d.Values == nil {
			erased.Through = max(erased.Through, seq)
		}
		for _, ref := range d.Values {
			if at, ok := ref.Position(); ok {
				erased.named[at] = true
			} else {
				erased.Blobs[ref.Blob] = true
			}
		}
	}
	return erased
}

// Is says whether the value at a path of the event at seq was erased.
func (e Erased) Is(seq int64, path string) bool {
	return seq != 0 && (seq <= e.Through || e.named[event.Position{Seq: seq, Path: path}])
}

// SeqOf is an event's seq, 0 for one with none.
func SeqOf(e Event) int64 {
	n, _ := e["seq"].(json.Number)
	seq, _ := n.Int64()
	return seq
}

// Of is a parsed event as its JSON value.
func Of(e event.Event) Event {
	v, _ := jsonv.Of(e)
	return v.(map[string]any)
}

// All are parsed events as their JSON values.
func All(events []event.Event) []Event {
	out := make([]Event, len(events))
	for i, e := range events {
		out[i] = Of(e)
	}
	return out
}

// Parsed are events read back as the format's types.
func Parsed(events []Event) ([]event.Event, error) {
	out := make([]event.Event, len(events))
	for i, e := range events {
		if err := jsonv.Into(e, &out[i]); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// OfInput is an input as its JSON value.
func OfInput(in port.NewInput) Event {
	v, _ := jsonv.Of(in)
	return v.(map[string]any)
}

// IsNone says whether there is no value to speak of: none, null or empty.
func IsNone(v any) bool { return v == nil || isEmpty(v) }
