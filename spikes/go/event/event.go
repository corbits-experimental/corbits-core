// Package event holds the protocol's log format: the envelope, one Go type
// per kernel kind and the module wrappers, parsed closed and written back
// as the same JSON.
package event

import (
	"bytes"
	"encoding/json"
	"fmt"
	"time"
)

// Format is the log format this package reads and writes (§8.2).
const Format = 1

// MaxEventBytes is the most bytes of JSON an event as stored may be (§2.2).
const MaxEventBytes = 262144

// Actor is the executor that appended an event and the lease it held, an
// integer of at least 1 (§2.1).
type Actor struct {
	ExecutorID string `json:"executorId"`
	Lease      int64  `json:"lease"`
}

// Event is one entry of a run's log. A NewEvent, before the store assigns
// its place, is an Event with Seq 0, which the JSON leaves out.
type Event struct {
	V           int         `json:"v"`
	RunID       string      `json:"runId"`
	Seq         int64       `json:"seq,omitzero"`
	ID          string      `json:"id"`
	At          string      `json:"at"`
	CausationID string      `json:"causationId,omitzero"`
	Actor       Actor       `json:"actor"`
	Kind        string      `json:"kind"`
	Data        Data        `json:"data"`
	Prev        string      `json:"prev,omitzero"`
	Proof       *Proof      `json:"proof,omitzero"`
	Blobs       []BlobEntry `json:"blobs,omitzero"`
}

// Data is the payload of an event of one kind. Every kernel kind has its
// own struct; Kind names the kind the struct is written as.
type Data interface {
	Kind() string
}

// Class says which of the four classes the event is.
func (e Event) Class() Class { return Classify(e.Kind).Class }

// UnmarshalJSON decodes the envelope and then the data as the type its
// kind names, refusing a key that type does not declare.
func (e *Event) UnmarshalJSON(b []byte) error {
	type envelope Event
	var raw struct {
		envelope
		Data json.RawMessage `json:"data"`
	}
	if err := strictDecode(b, &raw); err != nil {
		return err
	}
	data, err := DecodeData(raw.Kind, raw.Data)
	if err != nil {
		return err
	}
	*e = Event(raw.envelope)
	e.Data = data
	return nil
}

// DecodeData decodes data as the payload of kind.
func DecodeData(kind string, data []byte) (Data, error) {
	d, err := decodeData(kind, data)
	if err != nil {
		return nil, fmt.Errorf("%s data: %w", kind, err)
	}
	return d, nil
}

func decodeData(kind string, data []byte) (Data, error) {
	if k, ok := kernel[kind]; ok {
		return k.decode(data)
	}
	switch k := Classify(kind); {
	case !k.Known:
		return nil, &UnknownKind{Kind: kind}
	case k.Class == ClassIntent:
		return decodeInto(data, IntentData{kind: kind})
	case k.Class == ClassOutcome:
		return decodeInto(data, OutcomeData{kind: kind})
	case k.Class == ClassInput:
		return decodeInto(data, ModuleInputData{kind: kind})
	default:
		return decodeInto(data, ModuleDecisionData{kind: kind})
	}
}

// decodeAs decodes a kernel kind's data, whose type alone names its kind.
func decodeAs[T Data](data []byte) (Data, error) {
	var v T
	return decodeInto(data, v)
}

// decodeInto decodes data over v, which may already carry its kind.
func decodeInto[T Data](data []byte, v T) (Data, error) {
	if err := strictDecode(data, &v); err != nil {
		return nil, err
	}
	return v, nil
}

func strictDecode(b []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// FormatTime writes t as an IsoTime: UTC, to the millisecond (§2.1).
func FormatTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// ParseTime reads an IsoTime.
func ParseTime(s string) (time.Time, error) { return time.Parse(time.RFC3339Nano, s) }
