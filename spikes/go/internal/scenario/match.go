package scenario

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"

	"intx/schema"
)

// asJSON is v as a JSON value: maps, slices, strings, json.Numbers, bools
// and nil, each number as written.
func asJSON(v any) (any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return schema.Decode(b)
}

// matches says whether actual is expected: with partial, every key
// expected names, at any depth (arrays always whole, in order); without,
// every key. A number is written as JSON.stringify writes the double
// expected names, so an executor that keeps a payload's number exact past
// a double's precision does not match. Inside expected,
// {"$text": [parts]} is any string holding each part and {"$exact": value}
// is value with no key more.
func matches(actual, expected any, partial bool) bool {
	switch want := expected.(type) {
	case map[string]any:
		if special, ok := matcher(want); ok {
			return special(actual)
		}
		got, ok := actual.(map[string]any)
		if !ok || (!partial && len(got) != len(want)) {
			return false
		}
		for key, value := range want {
			if _, held := got[key]; !held || !matches(got[key], value, partial) {
				return false
			}
		}
		return true
	case []any:
		got, ok := actual.([]any)
		if !ok || len(got) != len(want) {
			return false
		}
		for i := range want {
			if !matches(got[i], want[i], partial) {
				return false
			}
		}
		return true
	case json.Number:
		got, ok := actual.(json.Number)
		spelled, err := schema.Doubles([]byte(want))
		return ok && err == nil && string(got) == string(spelled)
	}
	return reflect.DeepEqual(actual, expected)
}

// matcher is the test a matcher object stands for.
func matcher(want map[string]any) (func(any) bool, bool) {
	if len(want) != 1 {
		return nil, false
	}
	if parts, ok := want["$text"].([]any); ok {
		return func(actual any) bool {
			text, ok := actual.(string)
			for _, part := range parts {
				ok = ok && strings.Contains(text, fmt.Sprint(part))
			}
			return ok
		}, true
	}
	if exact, ok := want["$exact"]; ok {
		return func(actual any) bool { return matches(actual, exact, false) }, true
	}
	return nil, false
}

// first names the first item of actual that does not match expected's,
// or is empty when every one does and the lengths agree.
func first(what string, actual, expected []any) string {
	for i := range max(len(actual), len(expected)) {
		var got, want any
		if i < len(actual) {
			got = actual[i]
		}
		if i < len(expected) {
			want = expected[i]
		}
		if i >= len(actual) || i >= len(expected) || !matches(got, want, false) {
			return fmt.Sprintf("%s %d: expected %s, got %s", what, i+1, show(want, i < len(expected)), show(got, i < len(actual)))
		}
	}
	return ""
}

func show(v any, present bool) string {
	if !present {
		return "nothing"
	}
	b, _ := json.Marshal(v)
	return string(b)
}
