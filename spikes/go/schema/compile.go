package schema

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// node is one compiled subschema. A pointer field is a keyword the
// subschema may leave out.
type node struct {
	schema *Schema
	ref    string

	types    []string
	hasConst bool
	constVal any
	enum     []any

	pattern   *regexp.Regexp
	minLength *int
	maxLength *int

	minimum          *float64
	maximum          *float64
	exclusiveMinimum *float64

	items    *node
	minItems *int
	maxItems *int

	properties        map[string]*node
	patternProperties []patternProperty
	required          []string
	closed            bool  // additionalProperties: false
	additional        *node // additionalProperties as a schema
	maxProperties     *int

	anyOf []*node
	oneOf []*node
	not   *node
}

type patternProperty struct {
	pattern *regexp.Regexp
	node    *node
}

// annotations carry no constraint.
var annotations = map[string]bool{"description": true, "title": true, "$schema": true}

func compile(v any, s *Schema) (*node, error) {
	raw, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("subschema must be an object, got %T", v)
	}
	n := &node{}
	return n, compileInto(n, raw, s)
}

func compileInto(n *node, raw map[string]any, s *Schema) error {
	for key, v := range raw {
		if err := n.keyword(key, v, s); err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
	}
	return nil
}

func (n *node) keyword(key string, v any, s *Schema) error {
	var err error
	switch key {
	case "$ref":
		ref, _ := v.(string)
		name, ok := strings.CutPrefix(ref, "#/$defs/")
		if !ok {
			return fmt.Errorf("unsupported $ref %q", ref)
		}
		n.ref, n.schema = name, s
	case "type":
		n.types, err = stringsOf(v)
	case "const":
		n.hasConst, n.constVal = true, v
	case "enum":
		n.enum, _ = v.([]any)
	case "pattern":
		n.pattern, err = compilePattern(v)
	case "minLength":
		n.minLength, err = intOf(v)
	case "maxLength":
		n.maxLength, err = intOf(v)
	case "minimum":
		n.minimum, err = floatOf(v)
	case "maximum":
		n.maximum, err = floatOf(v)
	case "exclusiveMinimum":
		n.exclusiveMinimum, err = floatOf(v)
	case "items":
		n.items, err = compile(v, s)
	case "minItems":
		n.minItems, err = intOf(v)
	case "maxItems":
		n.maxItems, err = intOf(v)
	case "properties":
		n.properties, err = compileProperties(v, s)
	case "patternProperties":
		n.patternProperties, err = compilePatternProperties(v, s)
	case "required":
		n.required, err = stringsOf(v)
	case "additionalProperties":
		if b, ok := v.(bool); ok {
			n.closed = !b
		} else {
			n.additional, err = compile(v, s)
		}
	case "maxProperties":
		n.maxProperties, err = intOf(v)
	case "anyOf":
		n.anyOf, err = compileAll(v, s)
	case "oneOf":
		n.oneOf, err = compileAll(v, s)
	case "not":
		n.not, err = compile(v, s)
	default:
		if !annotations[key] {
			return fmt.Errorf("unsupported keyword")
		}
	}
	return err
}

// compilePattern compiles an ECMA-262 pattern as RE2. The schema keeps its
// patterns to the syntax both share (no lookaround, no backreferences).
func compilePattern(v any) (*regexp.Regexp, error) {
	src, ok := v.(string)
	if !ok {
		return nil, fmt.Errorf("want a string, got %T", v)
	}
	return regexp.Compile(src)
}

func compileProperties(v any, s *Schema) (map[string]*node, error) {
	raw, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("want an object, got %T", v)
	}
	out := make(map[string]*node, len(raw))
	for name, sub := range raw {
		n, err := compile(sub, s)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		out[name] = n
	}
	return out, nil
}

func compilePatternProperties(v any, s *Schema) ([]patternProperty, error) {
	raw, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("want an object, got %T", v)
	}
	var out []patternProperty
	for src, sub := range raw {
		p, err := compilePattern(src)
		if err != nil {
			return nil, err
		}
		n, err := compile(sub, s)
		if err != nil {
			return nil, err
		}
		out = append(out, patternProperty{p, n})
	}
	return out, nil
}

func compileAll(v any, s *Schema) ([]*node, error) {
	raw, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("want an array, got %T", v)
	}
	out := make([]*node, len(raw))
	for i, sub := range raw {
		n, err := compile(sub, s)
		if err != nil {
			return nil, err
		}
		out[i] = n
	}
	return out, nil
}

func stringsOf(v any) ([]string, error) {
	switch t := v.(type) {
	case string:
		return []string{t}, nil
	case []any:
		out := make([]string, len(t))
		for i, x := range t {
			s, ok := x.(string)
			if !ok {
				return nil, fmt.Errorf("want strings, got %T", x)
			}
			out[i] = s
		}
		return out, nil
	}
	return nil, fmt.Errorf("want string or strings, got %T", v)
}

func intOf(v any) (*int, error) {
	f, err := floatOf(v)
	if err != nil {
		return nil, err
	}
	i := int(*f)
	return &i, nil
}

func floatOf(v any) (*float64, error) {
	num, ok := v.(json.Number)
	if !ok {
		return nil, fmt.Errorf("want a number, got %T", v)
	}
	f, err := num.Float64()
	return &f, err
}
