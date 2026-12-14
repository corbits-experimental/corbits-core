package protocol

import (
	"encoding/json"
	"fmt"
)

// ValueRef is the schema's ValueRef, an anyOf of two closed objects that
// go-jsonschema would type as any value: bytes by their blob, or a value
// by its position. A `blob` key makes it the first, which holds nothing
// else, so a reference naming both is refused as the schema refuses it;
// any other object is read as a ValuePosition, which checks its own.
type ValueRef struct {
	Blob     *BlobName
	Position *ValuePosition
}

func (r *ValueRef) UnmarshalJSON(b []byte) error {
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(b, &keys); err != nil {
		return err
	}
	if keys == nil {
		return fmt.Errorf("ValueRef: must be an object")
	}
	if blob, ok := keys["blob"]; ok {
		if len(keys) != 1 {
			return fmt.Errorf("ValueRef: a blob is named alone, with no position")
		}
		var name BlobName
		if err := json.Unmarshal(blob, &name); err != nil {
			return fmt.Errorf("ValueRef: blob: %w", err)
		}
		*r = ValueRef{Blob: &name}
		return nil
	}
	var position ValuePosition
	if err := json.Unmarshal(b, &position); err != nil {
		return err
	}
	*r = ValueRef{Position: &position}
	return nil
}

func (r ValueRef) MarshalJSON() ([]byte, error) {
	if r.Blob != nil {
		return json.Marshal(struct {
			Blob BlobName `json:"blob"`
		}{*r.Blob})
	}
	return json.Marshal(r.Position)
}
