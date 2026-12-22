// Package codec is the two ways a value goes on the wire, JSON and CBOR,
// each reading exactly the values of the protocol's model: finite doubles,
// Unicode text, arrays and objects with each key once, 64 deep at most.
package codec

import (
	"fmt"

	"intx/event"
)

// Fault is why bytes are no value of the model.
type Fault string

const (
	Malformed    Fault = "malformed"
	TooDeep      Fault = "too-deep"
	DuplicateKey Fault = "duplicate-key"
	NotInModel   Fault = "not-in-model"
)

// Error is a refusal to read or write a value.
type Error struct {
	Fault  Fault
	Detail string
}

func (e *Error) Error() string { return string(e.Fault) + ": " + e.Detail }

// fail stops a reader or writer; caught turns it back into an error. The
// readers recurse at most event.MaxDepth deep, so this unwinds little.
func fail(fault Fault, format string, args ...any) {
	panic(&Error{fault, fmt.Sprintf(format, args...)})
}

func caught(err *error) {
	switch e := recover().(type) {
	case nil:
	case *Error:
		*err = e
	default:
		panic(e)
	}
}

func deeper(depth int) int {
	if depth >= event.MaxDepth {
		fail(TooDeep, "the value nests deeper than %d arrays and objects", event.MaxDepth)
	}
	return depth + 1
}

func addEntry(to map[string]any, key string, value any) {
	if _, twice := to[key]; twice {
		fail(DuplicateKey, "the key %q appears twice in one object", key)
	}
	to[key] = value
}
