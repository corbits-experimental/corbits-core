package schema

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"unicode/utf8"
)

// issues collects one sentence per way a value breaks its schema.
type issues []string

func (is *issues) add(format string, args ...any) { *is = append(*is, fmt.Sprintf(format, args...)) }

func (n *node) check(v any, path string, is *issues) {
	if n.ref != "" {
		target, err := n.schema.node(n.ref)
		if err != nil {
			is.add("%v", err)
			return
		}
		target.check(v, path, is)
	}
	if !n.typeMatches(v) {
		is.add("%s must be %s (was %s)", at(path), describeTypes(n.types), described(v))
		return
	}
	if n.hasConst && !equal(v, n.constVal) {
		is.add("%s must be %s (was %s)", at(path), show(n.constVal), show(v))
		return
	}
	if n.enum != nil && !inEnum(v, n.enum) {
		is.add("%s must be one of %s (was %s)", at(path), showAll(n.enum), show(v))
		return
	}
	switch t := v.(type) {
	case string:
		n.checkString(t, path, is)
	case json.Number:
		n.checkNumber(t, path, is)
	case []any:
		n.checkArray(t, path, is)
	case map[string]any:
		n.checkObject(t, path, is)
	}
	if n.not != nil && n.not.holds(v) {
		is.add("%s must not be %s", at(path), show(v))
	}
	if len(n.anyOf) > 0 {
		checkUnion(n.anyOf, false, v, path, is)
	}
	if len(n.oneOf) > 0 {
		checkUnion(n.oneOf, true, v, path, is)
	}
}

// holds reports whether v conforms to n.
func (n *node) holds(v any) bool {
	var is issues
	n.check(v, "", &is)
	return len(is) == 0
}

func (n *node) checkString(s, path string, is *issues) {
	// JSON Schema counts a string's length in code points.
	length := utf8.RuneCountInString(s)
	if n.minLength != nil && length < *n.minLength {
		is.add("%s must be at least %d characters", at(path), *n.minLength)
	}
	if n.maxLength != nil && length > *n.maxLength {
		is.add("%s must be at most %d characters", at(path), *n.maxLength)
	}
	if n.pattern != nil && !n.pattern.MatchString(s) {
		is.add("%s must match %s (was %s)", at(path), n.pattern, show(s))
	}
}

func (n *node) checkNumber(num json.Number, path string, is *issues) {
	f, _ := num.Float64()
	if n.minimum != nil && f < *n.minimum {
		is.add("%s must be at least %v (was %s)", at(path), *n.minimum, num)
	}
	if n.exclusiveMinimum != nil && f <= *n.exclusiveMinimum {
		is.add("%s must be more than %v (was %s)", at(path), *n.exclusiveMinimum, num)
	}
	if n.maximum != nil && f > *n.maximum {
		is.add("%s must be at most %v (was %s)", at(path), *n.maximum, num)
	}
}

func (n *node) checkArray(a []any, path string, is *issues) {
	if n.minItems != nil && len(a) < *n.minItems {
		is.add("%s must hold at least %d items", at(path), *n.minItems)
	}
	if n.maxItems != nil && len(a) > *n.maxItems {
		is.add("%s must hold at most %d items", at(path), *n.maxItems)
	}
	if n.items == nil {
		return
	}
	for i, x := range a {
		n.items.check(x, path+"["+strconv.Itoa(i)+"]", is)
	}
}

func (n *node) checkObject(o map[string]any, path string, is *issues) {
	for _, name := range n.required {
		if _, ok := o[name]; !ok {
			is.add("%s must be present", at(join(path, name)))
		}
	}
	if n.maxProperties != nil && len(o) > *n.maxProperties {
		is.add("%s must hold at most %d keys", at(path), *n.maxProperties)
	}
	for _, name := range sortedKeys(o) {
		sub := join(path, name)
		known := false
		if p, ok := n.properties[name]; ok {
			p.check(o[name], sub, is)
			known = true
		}
		for _, pp := range n.patternProperties {
			if pp.pattern.MatchString(name) {
				pp.node.check(o[name], sub, is)
				known = true
			}
		}
		switch {
		case known:
		case n.additional != nil:
			n.additional.check(o[name], sub, is)
		case n.closed:
			is.add("%s must be removed", at(sub))
		}
	}
}

// checkUnion checks v against alternatives, one of which it must match
// (exactly one when exactlyOne). When it matches none it reports the issues
// of the alternative it was meant to be, told by the keys that tell the
// alternatives apart (an event's kind, a block's type), so a refusal names a
// field rather than "no alternative".
func checkUnion(alternatives []*node, exactlyOne bool, v any, path string, is *issues) {
	var best issues
	bestScore, tied, matched := -1, false, 0
	for _, alt := range alternatives {
		var altIssues issues
		alt.check(v, path, &altIssues)
		if len(altIssues) == 0 {
			matched++
			continue
		}
		score, ok := alt.discriminates(v)
		switch {
		case !ok:
		case score > bestScore:
			best, bestScore, tied = altIssues, score, false
		case score == bestScore:
			tied = true
		}
	}
	switch {
	case matched == 1, matched > 1 && !exactlyOne:
	case matched > 1:
		is.add("%s must match one of %d shapes, and matches %d", at(path), len(alternatives), matched)
	case best != nil && !tied:
		*is = append(*is, best...)
	default:
		is.add("%s must match one of %d shapes, and matches none", at(path), len(alternatives))
	}
}

// discriminates scores how surely v was meant to be n: a point for each
// property whose const or pattern v's value matches. ok is false when one
// of those does not match, or v is not of n's type.
func (n *node) discriminates(v any) (score int, ok bool) {
	if n.ref != "" {
		target, err := n.schema.node(n.ref)
		if err != nil {
			return 0, false
		}
		return target.discriminates(v)
	}
	if alternatives := slices.Concat(n.anyOf, n.oneOf); len(alternatives) > 0 {
		for _, alt := range alternatives {
			if s, altOK := alt.discriminates(v); altOK && (!ok || s > score) {
				score, ok = s, true
			}
		}
		return score, ok
	}
	if !n.typeMatches(v) {
		return 0, false
	}
	o, isObject := v.(map[string]any)
	if !isObject {
		return 0, true
	}
	for name, p := range n.properties {
		if !p.hasConst && p.pattern == nil {
			continue
		}
		got, present := o[name]
		if !present || !p.holds(got) {
			return 0, false
		}
		score++
	}
	return score, true
}

func (n *node) typeMatches(v any) bool {
	if len(n.types) == 0 {
		return true
	}
	k := kindOf(v)
	for _, t := range n.types {
		if t == k || (t == "number" && k == "integer") {
			return true
		}
	}
	return false
}

// described is what kind of value v is, and for a number which.
func described(v any) string {
	if n, ok := v.(json.Number); ok {
		return "the number " + n.String()
	}
	switch kind := kindOf(v); kind {
	case "null":
		return kind
	case "array", "object":
		return "an " + kind
	default:
		return "a " + kind
	}
}

func kindOf(v any) string {
	switch t := v.(type) {
	case nil:
		return "null"
	case bool:
		return "boolean"
	case string:
		return "string"
	case json.Number:
		if isInteger(t) {
			return "integer"
		}
		return "number"
	case []any:
		return "array"
	case map[string]any:
		return "object"
	}
	return fmt.Sprintf("%T", v)
}

// isInteger reports whether n is a whole number, however it is spelled:
// 1, 1.0 and 1e0 all are.
func isInteger(n json.Number) bool {
	r, ok := ratOf(n)
	return ok && r.IsInt()
}
