package payload

import (
	"bytes"
	"context"
	"fmt"
	"io"

	"intx/blob"
	"intx/event"
	"intx/jsonv"
	"intx/port"
)

// SpillOver is the most bytes a value stays in its event at, unless a node
// is given another limit.
const SpillOver = 16_384

// emptied is the event with every value its blobs name empty.
func emptied(e Event) Event {
	data := e["data"]
	for _, entry := range ValueEntries(e) {
		if value := At(data, entry.Path); spillable(value) {
			data = With(data, entry.Path, emptyOf(value))
		}
	}
	return withField(e, "data", data)
}

type spill struct {
	path string
	text []byte
}

// overflowing are the values of more than over bytes still in the event.
func overflowing(e Event, over int) []spill {
	named := map[string]bool{}
	for _, entry := range ValueEntries(e) {
		named[entry.Path] = true
	}
	var out []spill
	for _, path := range pathsOf(e) {
		value := At(e["data"], path)
		if named[path] || !spillable(value) || isEmpty(value) {
			continue
		}
		if text := jsonv.Canonical(value); len(text) > over {
			out = append(out, spill{path, text})
		}
	}
	return out
}

// storedBytes is the event's size as stored, by a node that spills values
// of more than over bytes, or with none that spills nothing.
func storedBytes(e Event, over *int) int {
	stored := emptied(e)
	if over != nil {
		data := stored["data"]
		for _, s := range overflowing(e, *over) {
			data = With(data, s.path, emptyOf(At(data, s.path)))
		}
		stored = withField(stored, "data", data)
	}
	return jsonv.Size(stored)
}

// signedOver says whether an event is too large for its signatures alone,
// which never leave it.
func signedOver(e Event, room int) bool {
	sigs := At(e["data"], "/sigs")
	if sigs == nil {
		sigs = At(e["data"], "/answer/sigs")
	}
	return sigs != nil && storedBytes(e, new(int))+room > event.MaxEventBytes
}

// TooLarge says why an event is larger than an event may be once stored,
// with room more bytes a store adds, or is empty. over is the most bytes a
// value stays in its event at, nil for a node with no blob store.
func TooLarge(e Event, over *int, room int) string {
	size := storedBytes(e, over) + room
	if size <= event.MaxEventBytes {
		return ""
	}
	fix := ""
	switch {
	case signedOver(e, room):
		fix = ": its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures"
	case over == nil:
		fix = ": give the node a blob store (ports.blobs) and its payloads leave the log"
	}
	return fmt.Sprintf("%s is %d bytes, over the %d an event may be%s", kindOf(e), size, event.MaxEventBytes, fix)
}

// Spill puts each value of more than over bytes into the run's blobs and
// answers the event as stored, naming them.
func Spill(ctx context.Context, blobs port.Blobs, runID string, e Event, over int) (Event, error) {
	listed := Listing(e)
	entries := Entries(listed)
	for _, s := range overflowing(listed, over) {
		size := int64(len(s.text))
		put, err := blobs.Put(ctx, port.PutBlobRequest{RunID: runID, Size: &size, Bytes: bytes.NewReader(s.text)})
		if err != nil {
			return nil, err
		}
		entries = append(entries, event.BlobEntry{Path: s.path, Blob: put.Blob, Size: size})
	}
	return emptied(withEntries(listed, entries)), nil
}

// AbsentValue is a value an event names in a blob its reader did not find.
type AbsentValue struct {
	Seq  int64  `json:"seq,omitzero"`
	Kind string `json:"kind"`
	Path string `json:"path"`
	Blob string `json:"blob"`
}

// Absent are the values of events named in blobs and still empty.
func Absent(events []Event) []AbsentValue {
	absent := []AbsentValue{}
	for _, e := range events {
		for _, entry := range ValueEntries(e) {
			if isEmpty(At(e["data"], entry.Path)) {
				absent = append(absent, AbsentValue{SeqOf(e), kindOf(e), entry.Path, entry.Blob})
			}
		}
	}
	return absent
}

// Filled says whether an event holds a value its blobs name.
func Filled(e Event) bool {
	for _, entry := range ValueEntries(e) {
		if !isEmpty(At(e["data"], entry.Path)) {
			return true
		}
	}
	return false
}

// Getter is the part of a blob store a reader needs.
type Getter interface {
	Get(ctx context.Context, req port.GetBlobRequest) (*port.BlobBody, error)
}

// Fill puts back each value events name in a blob the run holds and no
// erasure took, and answers those that stay absent.
func Fill(ctx context.Context, blobs Getter, runID string, events []Event, erased Erased) ([]Event, []AbsentValue, error) {
	filled := make([]Event, len(events))
	for i, e := range events {
		filled[i] = e
		for _, entry := range ValueEntries(e) {
			if erased.Is(SeqOf(e), entry.Path) {
				continue
			}
			value, ok, err := valueOf(ctx, blobs, runID, entry.Blob)
			if err != nil {
				return nil, nil, err
			}
			if ok {
				filled[i] = withField(filled[i], "data", With(filled[i]["data"], entry.Path, value))
			}
		}
	}
	return filled, Absent(filled), nil
}

// valueOf reads the value a blob holds, refusing bytes the blob's name is
// not the name of.
func valueOf(ctx context.Context, blobs Getter, runID, name string) (any, bool, error) {
	held, err := blobs.Get(ctx, port.GetBlobRequest{RunID: runID, Blob: name, Stored: true})
	if err != nil || held == nil {
		return nil, false, err
	}
	stored, err := io.ReadAll(held.Bytes)
	if err != nil {
		return nil, false, err
	}
	if blob.Name(stored) != name {
		return nil, false, fmt.Errorf("blob %s is not the bytes it names", name)
	}
	value, err := jsonv.Decode(stored[blob.SaltBytes:])
	return value, err == nil, err
}
