package main

// A stepped row's expectations (stepped/expect.ts): judged by the matching
// rule under `subset`, after each input operator in them is worked out to
// {"$literal": value}, so it is compared exactly, and each "$" name the row
// already holds likewise. A "$" name not yet bound is left for the matcher
// to bind, then kept for the steps after.

import (
	"errors"
	"fmt"
	"slices"
)

// The request operators, which an expectation may use too.
var inputOperators = []string{"$literal", "$maybe", "$with", "$jcsSize", "$blobName", "$byteLength", "$slice", "$repeat", "$join", "$at", "$seal", "$open", "$sha256", "$asText"}

// literal wraps a value the row holds so it is matched exactly.
func literal(v any) any { return obj("$literal", v) }

func (s *scope) prepared(expected any) (any, error) {
	name, operand, isOp := stepOperator(expected)
	switch {
	case isOp && name == "$":
		if value, err := s.lookup(jsString(operand)); err == nil {
			return literal(value), nil
		}
		return expected, nil
	case isOp && name == "$text":
		// $text's parts are strings the row may hold by name.
		if parts, ok := operand.([]any); ok {
			resolved, err := s.resolve(parts)
			return obj("$text", resolved), err
		}
	case isOp && slices.Contains(inputOperators, name):
		return s.preparedInput(expected)
	case isOp:
		inner, err := s.prepared(operand)
		return obj(name, inner), err
	case isBytes(expected):
		b, err := canonicalBytes(expected)
		return literal(b), err
	}
	switch x := expected.(type) {
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			value, err := s.prepared(item)
			if err != nil {
				return nil, err
			}
			out[i] = value
		}
		return out, nil
	case *object:
		out := newObject()
		for _, k := range x.keys() {
			value, err := s.prepared(x.vals[k])
			if err != nil {
				return nil, err
			}
			out.set(k, value)
		}
		return out, nil
	}
	return expected, nil
}

func (s *scope) preparedInput(expected any) (any, error) {
	value, err := s.resolve(expected)
	if err != nil {
		return nil, err
	}
	b, err := canonicalBytes(value)
	return literal(b), err
}

// match is why actual fails expected, as a step's failure says it, or nil;
// it keeps the names the match bound.
func (s *scope) match(actual, expected any, at string, typeOf func(string, any) bool) (err error) {
	want, err := s.prepared(expected)
	if err != nil {
		return err
	}
	defer func() {
		thrown := recover()
		if p, ok := thrown.(matchPanic); ok {
			err = errors.New(string(p))
		} else if thrown != nil {
			panic(thrown)
		}
	}()
	bindings := map[string]any{}
	found := walker{bindings: bindings, typeOf: typeOf}.walk(want, actual, "")
	if found != nil {
		where := at + found.at
		if where == "" {
			where = "answer"
		}
		got, ok := stringify(found.actual)
		if !ok {
			got = "nothing"
		}
		return fmt.Errorf("%s %s: expected %s, got %s", where, found.why, text(found.expected), got)
	}
	for name, value := range bindings {
		s.names[name] = value
	}
	return nil
}

// defTypeOf judges $type by the def of protocol.schema.json it names; a
// name that is no def fails the step rather than passing it.
func defTypeOf(v *validator) func(string, any) bool {
	const file = "../../schema/protocol.schema.json"
	return func(name string, value any) bool {
		defs, _ := v.doc(file).(map[string]any)["$defs"].(map[string]any)
		if _, ok := defs[name]; !ok {
			panic(matchPanic("$type " + name + " names no def"))
		}
		if value == absent {
			return false
		}
		return len(v.check(file+"#/$defs/"+name, plain(value))) == 0
	}
}
