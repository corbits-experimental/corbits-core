package schema

import (
	"encoding/json"
	"fmt"
)

// Shape is one JSON Schema of its own, such as a module's for its events.
type Shape struct {
	JSON json.RawMessage
	node *node
}

// Compile reads a JSON Schema that refers to nothing outside itself.
func Compile(raw string) (*Shape, error) {
	v, err := Decode([]byte(raw))
	if err != nil {
		return nil, err
	}
	n, err := compile(v, nil)
	if err != nil {
		return nil, fmt.Errorf("schema %s: %w", raw, err)
	}
	return &Shape{json.RawMessage(raw), n}, nil
}

// MustCompile is Compile for a schema written in the program.
func MustCompile(raw string) *Shape {
	s, err := Compile(raw)
	if err != nil {
		panic(err)
	}
	return s
}

// Check says each way raw is not of the shape; none means it is.
func (s *Shape) Check(raw json.RawMessage) []string {
	v, err := Decode(raw)
	if err != nil {
		return []string{err.Error()}
	}
	return s.CheckValue(v)
}

// CheckValue is Check for a value decoded already, as Decode has it.
func (s *Shape) CheckValue(v any) []string {
	var is issues
	s.node.check(v, "", &is)
	return is
}
