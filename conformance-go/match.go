package main

// The corpus's matching rule (operators version 1) for the pure rows, the
// replays and the scenarios, whose values encoding/json decodes: one Go
// matcher, stepmatch.go's walker (packages/protocol/src/conformance/
// match.ts states the rule), reached by turning those values into the
// walker's. match/operators.jsonl is the table both languages' matchers
// are held to (match_test.go).

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
)

// missing stands for a key the answer does not hold.
type missingT struct{}

var missing = missingT{}

type matcher struct {
	exact    bool
	bindings map[string]any
	typeOf   func(name string, value any) bool
}

func sameJSON(a, b any) bool {
	return reflect.DeepEqual(clean(a), clean(b))
}

// clean drops what JSON cannot hold apart from absence.
func clean(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, val := range x {
			if val != missing {
				out[k] = clean(val)
			}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = clean(val)
		}
		return out
	}
	return v
}

func show(v any) string {
	if v == missing {
		return "nothing"
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// walkerValue is a decoded value as the walker holds it: objects with
// their keys (sorted, as encoding/json leaves no order), missing as absent.
func walkerValue(v any) any {
	switch x := v.(type) {
	case missingT:
		return absent
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		o := newObject()
		for _, k := range keys {
			o.set(k, walkerValue(x[k]))
		}
		return o
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = walkerValue(item)
		}
		return out
	}
	return v
}

// match returns the first way actual fails expected, or ""; a row the
// matcher cannot read (an unknown operator) fails with why.
func (m *matcher) match(e, a any, at string) (miss string) {
	defer func() {
		if p, ok := recover().(matchPanic); ok {
			miss = string(p)
		}
	}()
	typeOf := func(name string, value any) bool {
		return m.typeOf != nil && value != absent && m.typeOf(name, plain(value))
	}
	bound := map[string]any{}
	for k, v := range m.bindings {
		bound[k] = walkerValue(v)
	}
	found := walker{exact: m.exact, bindings: bound, typeOf: typeOf}.walk(walkerValue(e), walkerValue(a), at)
	for k, v := range bound {
		m.bindings[k] = plain(v)
	}
	if found == nil {
		return ""
	}
	got, ok := stringify(found.actual)
	if !ok {
		got = "nothing"
	}
	return fmt.Sprintf("at %s %s: expected %s, answered %s", found.at+"/", found.why, text(found.expected), got)
}
