// Package protocol is the protocol's types as go-jsonschema generates them
// from the published schema, and what it cannot generate, the unions of an
// event: the event itself, read by picking its member from its kind; an
// outcome's result (result.go); and a reference to a value (value_ref.go).
package protocol

//go:generate go run ../cmd/split ../../../packages/protocol/schema/protocol.schema.json ../gen/leaf.schema.json kinds_gen.go
//go:generate go tool go-jsonschema -p protocol --tags json -o types_gen.go ../gen/leaf.schema.json

import (
	"encoding/json"
	"fmt"
	"regexp"
)

// A module's member, matched by its class's kind pattern less the names a
// module may not take (the schema's `pattern` beside `not`).
type moduleKind struct {
	pattern, reserved *regexp.Regexp
	member            func() any
}

type kinds struct {
	kernel map[string]func() any
	module []moduleKind
}

func (k kinds) member(kind string) (any, error) {
	if member, ok := k.kernel[kind]; ok {
		return member(), nil
	}
	for _, m := range k.module {
		if m.pattern.MatchString(kind) && !m.reserved.MatchString(kind) {
			return m.member(), nil
		}
	}
	return nil, fmt.Errorf("kind %q is no event kind", kind)
}

// Event holds the generated member its kind names.
type Event struct{ Member any }

// NewEvent is an event before the store gives it a seq.
type NewEvent struct{ Member any }

func read(table kinds, b []byte) (any, error) {
	var head struct {
		Kind *string `json:"kind"`
	}
	if err := json.Unmarshal(b, &head); err != nil {
		return nil, err
	}
	if head.Kind == nil {
		return nil, fmt.Errorf("kind: required")
	}
	member, err := table.member(*head.Kind)
	if err != nil {
		return nil, err
	}
	return member, json.Unmarshal(b, member)
}

func (e *Event) UnmarshalJSON(b []byte) (err error) {
	e.Member, err = read(eventKinds, b)
	return err
}

func (e Event) MarshalJSON() ([]byte, error) { return json.Marshal(e.Member) }

func (e *NewEvent) UnmarshalJSON(b []byte) (err error) {
	e.Member, err = read(newEventKinds, b)
	return err
}

func (e NewEvent) MarshalJSON() ([]byte, error) { return json.Marshal(e.Member) }
