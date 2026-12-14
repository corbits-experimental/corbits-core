// Package schema checks JSON values against the protocol's published JSON
// Schema (packages/protocol/schema/protocol.schema.json). It implements the
// subset of draft 2020-12 that file uses, so the language-neutral file stays
// the one source of what a closed shape takes.
package schema

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
)

// Schema is a loaded schema file. Definitions compile on first use.
type Schema struct {
	defs map[string]map[string]any

	mu       sync.Mutex
	compiled map[string]*node
}

// Load reads a schema file whose definitions sit under "$defs".
func Load(path string) (*Schema, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var doc struct {
		Defs map[string]map[string]any `json:"$defs"`
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("schema %s: %w", path, err)
	}
	return &Schema{defs: doc.Defs, compiled: map[string]*node{}}, nil
}

// Validate checks value, as decoded by Decode, against definition def and
// returns one sentence per issue; none means it conforms.
func (s *Schema) Validate(def string, value any) []string {
	n, err := s.node(def)
	if err != nil {
		return []string{err.Error()}
	}
	var is issues
	n.check(value, "", &is)
	return is
}

// ValidateJSON decodes raw and validates it against def.
func (s *Schema) ValidateJSON(def string, raw []byte) []string {
	v, err := Decode(raw)
	if err != nil {
		return []string{err.Error()}
	}
	return s.Validate(def, v)
}

// Decode reads JSON the way Validate expects it: numbers kept as
// json.Number so no integer is rounded through float64.
func Decode(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if dec.More() {
		return nil, errors.New("trailing data after JSON value")
	}
	return v, nil
}

func (s *Schema) node(def string) (*node, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n, ok := s.compiled[def]; ok {
		return n, nil
	}
	raw, ok := s.defs[def]
	if !ok {
		return nil, fmt.Errorf("schema has no definition %q", def)
	}
	n := &node{}
	// Registered before compiling so a recursive $ref finds it.
	s.compiled[def] = n
	if err := compileInto(n, raw, s); err != nil {
		delete(s.compiled, def)
		return nil, fmt.Errorf("definition %s: %w", def, err)
	}
	return n, nil
}
