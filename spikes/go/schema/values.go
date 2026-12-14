package schema

import (
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"slices"
	"strconv"
	"strings"
)

// EqualJSON reports whether a and b are the same JSON value: numbers by
// value, objects regardless of key order. Text that is not JSON equals
// nothing.
func EqualJSON(a, b []byte) bool {
	x, errA := Decode(a)
	y, errB := Decode(b)
	return errA == nil && errB == nil && equal(x, y)
}

// Doubles writes every number in raw as the IEEE 754 double nearest it,
// spelled as JSON.stringify spells that double, and
// leaves every other byte as it is: 3.0 becomes 3, and
// 9007199254740993 becomes 9007199254740992. A number beyond a double's
// range has no such spelling and is refused. Text that is not JSON is
// returned as it is, for the decoder to refuse.
func Doubles(raw []byte) ([]byte, error) {
	if !json.Valid(raw) {
		return raw, nil
	}
	out := make([]byte, 0, len(raw))
	for i := 0; i < len(raw); {
		c := raw[i]
		switch {
		case c == '"':
			end := stringEnd(raw, i)
			out = append(out, raw[i:end]...)
			i = end
		case c == '-' || '0' <= c && c <= '9':
			end := i + 1
			for end < len(raw) && strings.IndexByte("+-.eE0123456789", raw[end]) >= 0 {
				end++
			}
			f, err := strconv.ParseFloat(string(raw[i:end]), 64)
			switch {
			case err != nil && math.IsInf(f, 0):
				return nil, fmt.Errorf("number %s is beyond a double's range", raw[i:end])
			default:
				out = appendDouble(out, f)
			}
			i = end
		default:
			out = append(out, c)
			i++
		}
	}
	return out, nil
}

// stringEnd is the index just past the JSON string that begins at start.
func stringEnd(raw []byte, start int) int {
	for i := start + 1; i < len(raw); i++ {
		switch raw[i] {
		case '\\':
			i++
		case '"':
			return i + 1
		}
	}
	return len(raw)
}

// appendDouble spells f as JSON.stringify does: encoding/json follows
// ECMAScript's Number::toString, but for -0, which JavaScript writes 0.
func appendDouble(out []byte, f float64) []byte {
	if f == 0 {
		return append(out, '0')
	}
	b, _ := json.Marshal(f)
	return append(out, b...)
}

func equal(a, b any) bool {
	switch x := a.(type) {
	case json.Number:
		y, ok := b.(json.Number)
		if !ok {
			return false
		}
		rx, okx := ratOf(x)
		ry, oky := ratOf(y)
		return okx && oky && rx.Cmp(ry) == 0
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !equal(x[i], y[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for k, v := range x {
			w, ok := y[k]
			if !ok || !equal(v, w) {
				return false
			}
		}
		return true
	default:
		return a == b
	}
}

func ratOf(n json.Number) (*big.Rat, bool) { return new(big.Rat).SetString(string(n)) }

func inEnum(v any, enum []any) bool {
	return slices.ContainsFunc(enum, func(e any) bool { return equal(v, e) })
}

func at(path string) string {
	if path == "" {
		return "the value"
	}
	return path
}

func join(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

func show(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "?"
	}
	if len(b) > 80 {
		return string(b[:77]) + "..."
	}
	return string(b)
}

func showAll(vs []any) string {
	parts := make([]string, len(vs))
	for i, v := range vs {
		parts[i] = show(v)
	}
	return strings.Join(parts, ", ")
}

func describeTypes(types []string) string {
	if len(types) == 1 {
		if strings.ContainsAny(types[0][:1], "aeiou") {
			return "an " + types[0]
		}
		return "a " + types[0]
	}
	return "one of " + strings.Join(types, ", ")
}

func sortedKeys(o map[string]any) []string {
	keys := make([]string, 0, len(o))
	for k := range o {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
