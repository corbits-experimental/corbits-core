package event

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"intx/schema"
)

// Codec parses and checks events against the protocol's JSON Schema.
type Codec struct {
	schema *schema.Schema
}

// NewCodec checks with s.
func NewCodec(s *schema.Schema) *Codec { return &Codec{schema: s} }

// Invalid is a value of a shape the format refuses; each issue names a path.
type Invalid struct {
	Issues []string
}

func (e *Invalid) Error() string { return strings.Join(e.Issues, "; ") }

// UnknownKind is an event whose kind is no kernel kind and is not spelled
// as a module's.
type UnknownKind struct {
	Kind string
}

func (e *UnknownKind) Error() string {
	return fmt.Sprintf("kind %q is neither a kernel kind nor of the module grammar", e.Kind)
}

// UnsupportedFormat is an event of a format this reader does not know.
type UnsupportedFormat struct {
	Seq int64
	V   any
}

func (e *UnsupportedFormat) Error() string {
	return fmt.Sprintf("seq %d: format %v, and this reader reads up to %d", e.Seq, e.V, Format)
}

// Failure is the refusal as the protocol spells it.
func (e *UnsupportedFormat) Failure() Failure {
	return Failure{Code: "unsupported-format", Message: e.Error()}
}

// ParseEvent checks raw as a stored Event and decodes it.
func (c *Codec) ParseEvent(raw []byte) (Event, error) { return c.parse("Event", raw) }

// ParseNewEvent checks raw as a NewEvent, one with no seq yet.
func (c *Codec) ParseNewEvent(raw []byte) (Event, error) { return c.parse("NewEvent", raw) }

// parse refuses, in this order, what is not JSON, an unknown format, an
// unknown kind and any other shape the schema does not take. Every number
// is read as the double nearest it, so 1.0 decodes into
// an integer field and an integer past 2^53 − 1 meets the schema's bound
// as the double a reader in any language reads.
func (c *Codec) parse(def string, raw []byte) (Event, error) {
	doubles, beyond := schema.Doubles(raw)
	if beyond == nil {
		raw = doubles
	}
	v, err := schema.Decode(raw)
	if err != nil {
		return Event{}, &Invalid{Issues: []string{err.Error()}}
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return Event{}, &Invalid{Issues: []string{"an event must be an object"}}
	}
	if nestsTooDeep(v) {
		return Event{}, tooDeep
	}
	if obj["v"] != json.Number(fmt.Sprint(Format)) {
		seq, _ := obj["seq"].(json.Number)
		n, _ := seq.Int64()
		return Event{}, &UnsupportedFormat{Seq: n, V: obj["v"]}
	}
	if kind, ok := obj["kind"].(string); ok && !Classify(kind).Known {
		return Event{}, &UnknownKind{Kind: kind}
	}
	if beyond != nil {
		return Event{}, &Invalid{Issues: []string{beyond.Error()}}
	}
	if issues := c.schema.Validate(def, v); len(issues) > 0 {
		return Event{}, &Invalid{Issues: issues}
	}
	var e Event
	if err := json.Unmarshal(raw, &e); err != nil {
		return Event{}, &Invalid{Issues: []string{err.Error()}}
	}
	return e, nil
}

// Check validates an event this process built before it is appended, and
// returns it as the format holds it: each number the double nearest it.
func (c *Codec) Check(e Event) (Event, error) {
	raw, err := json.Marshal(e)
	if err != nil {
		return Event{}, err
	}
	def := "Event"
	if e.Seq == 0 {
		def = "NewEvent"
	}
	return c.parse(def, raw)
}

// CheckValue validates raw against any definition of the schema, such as
// "PortOps.inference.complete.issued".
func (c *Codec) CheckValue(def string, raw json.RawMessage) error {
	if issues := c.schema.ValidateJSON(def, raw); len(issues) > 0 {
		return &Invalid{Issues: issues}
	}
	return nil
}

var tooDeep = &Invalid{Issues: []string{fmt.Sprintf("nests deeper than %d arrays and objects", MaxDepth)}}

// CheckDepth refuses a value that nests deeper than an event may.
func CheckDepth(raw json.RawMessage) error {
	v, err := schema.Decode(raw)
	if err != nil {
		return &Invalid{Issues: []string{err.Error()}}
	}
	if nestsTooDeep(v) {
		return tooDeep
	}
	return nil
}

// MaxDepth is the deepest an event nests, arrays and objects along one path,
// the event itself counted.
const MaxDepth = 64

// nestsTooDeep measures v with a stack of its own, so no value however deep
// is walked by recursion.
func nestsTooDeep(v any) bool {
	type at struct {
		value any
		depth int
	}
	stack := []at{{v, 1}}
	for len(stack) > 0 {
		next := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		var inner []any
		switch value := next.value.(type) {
		case map[string]any:
			for _, x := range value {
				inner = append(inner, x)
			}
		case []any:
			inner = value
		default:
			continue
		}
		if next.depth > MaxDepth {
			return true
		}
		for _, x := range inner {
			stack = append(stack, at{x, next.depth + 1})
		}
	}
	return false
}

// ParseFailure is the failure of a log whose event at seq did not parse for
// its format or its kind; ok is false for any other error.
func ParseFailure(err error, seq int64) (f Failure, ok bool) {
	if format, is := errors.AsType[*UnsupportedFormat](err); is {
		return format.Failure(), true
	}
	if kind, is := errors.AsType[*UnknownKind](err); is {
		return Failure{Code: "unknown-kind", Message: fmt.Sprintf("seq %d: %v", seq, kind)}, true
	}
	return Failure{}, false
}
