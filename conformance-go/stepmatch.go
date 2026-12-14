package main

// The corpus's matching rule as match.ts has it, step for step, so a
// stepped row fails at the same place and for the same reason as under the
// TypeScript runner: match.go's rule for the pure rows says the same about
// a value but words its mismatches its own way, and has no $all, $not or
// $contains. Values here are stepjson.go's: objects in JavaScript's key
// order and `absent` for a key not held.

import (
	"slices"
	"strings"
)

var stepOperators = []string{"$", "$literal", "$absent", "$any", "$type", "$oneOf", "$set", "$subsequence", "$len", "$gt", "$ne", "$exact", "$all", "$not", "$contains", "$text"}

// matchPanic is a row the matcher cannot read (an unknown operator, a
// $type naming no def): match.ts throws, and the step fails with it.
type matchPanic string

type mismatch struct {
	at, why          string
	expected, actual any
}

type walker struct {
	exact    bool
	bindings map[string]any
	typeOf   func(name string, value any) bool
}

func (s walker) with(bindings map[string]any) walker {
	return walker{exact: s.exact, bindings: bindings, typeOf: s.typeOf}
}

func matchOperator(v any) (string, any, bool) {
	name, arg, ok := stepOperator(v)
	if ok && !slices.Contains(stepOperators, name) {
		panic(matchPanic("unknown operator " + name))
	}
	return name, arg, ok
}

// same is sameJson: equal as JSON values, an absent key as no key.
func same(a, b any) bool {
	switch x := a.(type) {
	case []any:
		y, ok := b.([]any)
		return ok && slices.EqualFunc(x, y, same)
	case *object:
		y, ok := b.(*object)
		if !ok {
			return false
		}
		px, py := present(x), present(y)
		return len(px) == len(py) && !slices.ContainsFunc(px, func(k string) bool { return !same(x.vals[k], y.at(k)) })
	}
	return a == b
}

func present(o *object) []string {
	return slices.DeleteFunc(o.keys(), func(k string) bool { return o.vals[k] == absent })
}

func codeOfRefusal(r any) any {
	if o, ok := r.(*object); ok {
		return o.at("code")
	}
	return r
}

// refusesAs: a refusal answered as the codes it may be matches any one.
func refusesAs(want, got any) bool {
	codes := []any{codeOfRefusal(got)}
	if list, ok := codes[0].([]any); ok {
		codes = list
	}
	return slices.ContainsFunc(codes, func(one any) bool { return same(codeOfRefusal(want), one) })
}

func (s walker) walk(e, a any, at string) *mismatch {
	miss := func(why string) *mismatch { return &mismatch{at, why, e, a} }
	if name, arg, ok := matchOperator(e); ok {
		return s.operator(name, arg, a, at, miss)
	}
	switch x := e.(type) {
	case []any:
		list, ok := a.([]any)
		if !ok || len(list) != len(x) {
			return miss("is not a list of " + jsString(float64(len(x))))
		}
		for i, item := range x {
			if found := s.walk(item, list[i], at+"/"+jsString(float64(i))); found != nil {
				return found
			}
		}
		return nil
	case *object:
		return s.object(x, a, at, miss)
	}
	if same(e, a) {
		return nil
	}
	return miss("differs")
}

func (s walker) object(e *object, a any, at string, miss func(string) *mismatch) *mismatch {
	got, ok := a.(*object)
	if !ok {
		return miss("is not an object")
	}
	for _, k := range e.keys() {
		want := e.vals[k]
		if k == "refused" {
			if !refusesAs(want, got.at(k)) {
				return &mismatch{at + "/refused", "refuses otherwise", want, got.at(k)}
			}
			continue
		}
		if found := s.walk(want, got.at(k), at+"/"+k); found != nil {
			return found
		}
	}
	if s.exact {
		for _, k := range present(got) {
			if _, held := e.get(k); !held {
				return miss("holds " + k + ", which the row does not")
			}
		}
	}
	return nil
}

func (s walker) operator(name string, arg, a any, at string, miss func(string) *mismatch) *mismatch {
	ok := func(holds bool, why string) *mismatch {
		if holds {
			return nil
		}
		return miss(why)
	}
	switch name {
	case "$exact", "$all", "$not", "$contains":
		return s.composed(name, arg, a, at, miss)
	case "$":
		return s.bound(jsString(arg), a, miss)
	case "$literal":
		return ok(same(arg, a), "differs")
	case "$absent":
		return ok(a == absent || a == nil, "is present")
	case "$any":
		return ok(a != absent, "is absent")
	case "$type":
		return ok(s.typeOf(jsString(arg), a), "is not a "+jsString(arg))
	case "$len":
		return ok(lengthOf(a) == arg, "is not of length "+jsString(arg))
	case "$gt":
		n, isNumber := a.(float64)
		return ok(isNumber && n > toNumber(s.resolved(arg)), "is not greater")
	case "$ne":
		return ok(!same(a, s.resolved(arg)), "equals what it must not")
	case "$oneOf":
		alts, _ := arg.([]any)
		return ok(slices.ContainsFunc(alts, func(alt any) bool { return s.fits(alt, a, at) }), "is none of $oneOf")
	case "$text":
		str, isString := a.(string)
		parts, _ := arg.([]any)
		return ok(isString && !slices.ContainsFunc(parts, func(p any) bool { return !strings.Contains(str, jsString(p)) }), "lacks that text")
	}
	want, _ := arg.([]any)
	list, isList := a.([]any)
	if name == "$set" {
		return ok(isList && s.permuted(want, list, at), "is not that set")
	}
	return ok(isList && s.ordered(want, list, at), "lacks that subsequence")
}

func (s walker) composed(name string, arg, a any, at string, miss func(string) *mismatch) *mismatch {
	switch name {
	case "$exact":
		inner := s
		inner.exact = true
		return inner.walk(arg, a, at)
	case "$all":
		// Every operand is walked, each binding what it meets, and the
		// first mismatch is the answer.
		var first *mismatch
		each, _ := arg.([]any)
		for _, one := range each {
			if found := s.walk(one, a, at); found != nil && first == nil {
				first = found
			}
		}
		return first
	case "$not":
		if s.with(copyBindings(s.bindings)).fits(arg, a, at) {
			return miss("matches")
		}
		return nil
	}
	list, isList := a.([]any)
	if isList && slices.ContainsFunc(list, func(item any) bool { return s.fits(arg, item, at) }) {
		return nil
	}
	return miss("holds no such item")
}

func (s walker) bound(name string, a any, miss func(string) *mismatch) *mismatch {
	held, ok := s.bindings[name]
	if !ok {
		s.bindings[name] = a
		return nil
	}
	if !same(held, a) {
		return miss("is not " + name)
	}
	return nil
}

func (s walker) resolved(arg any) any {
	name, operand, ok := matchOperator(arg)
	if ok && name == "$literal" {
		return operand
	}
	if ok && name == "$" {
		if held, bound := s.bindings[jsString(operand)]; bound {
			return held
		}
		return absent
	}
	return arg
}

// lengthOf is a list's or a string's length as JavaScript counts it.
func lengthOf(a any) any {
	switch x := a.(type) {
	case []any:
		return float64(len(x))
	case string:
		return float64(utf16Len(x))
	}
	return absent
}

func copyBindings(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// fits tries e against a on a copy of the bindings, keeping them if it fits.
func (s walker) fits(e, a any, at string) bool {
	trial := copyBindings(s.bindings)
	if s.with(trial).walk(e, a, at) != nil {
		return false
	}
	for k, v := range trial {
		s.bindings[k] = v
	}
	return true
}

func (s walker) permuted(e, a []any, at string) bool {
	if len(e) != len(a) {
		return false
	}
	free := slices.Clone(a)
	for _, want := range e {
		i := slices.IndexFunc(free, func(got any) bool { return s.fits(want, got, at) })
		if i < 0 {
			return false
		}
		free = slices.Delete(free, i, i+1)
	}
	return true
}

func (s walker) ordered(e, a []any, at string) bool {
	from := 0
	for _, want := range e {
		for from < len(a) && !s.fits(want, a[from], at) {
			from++
		}
		from++
		if from > len(a) {
			return false
		}
	}
	return true
}
