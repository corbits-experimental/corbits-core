package main

// What a stepped row's names are bound to as it runs (stepped/bind.ts): a
// value minted for each `fresh` name, its templates, the answers it saved,
// the testee's fixture and the key pairs it made. A one-key object whose
// key starts with "$" is an operator; "$literal" escapes a value that
// holds one.

import (
	"crypto/ecdh"
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"
	"time"
)

// nothingT is what "$maybe" of a name bound to nothing resolves to: the
// key holding it is dropped.
type nothingT struct{}

var nothing = nothingT{}

var minted = 0

func mint(name string) string {
	minted++
	const digits = "0123456789abcdefghijklmnopqrstuvwxyz"
	suffix := make([]byte, 6)
	for i := range suffix {
		suffix[i] = digits[rand.IntN(len(digits))]
	}
	return name + "-" + strconv.FormatInt(int64(minted), 36) + string(suffix)
}

// stepOperator is v's operator name and operand, if v is one.
func stepOperator(v any) (string, any, bool) {
	o, ok := v.(*object)
	if !ok || len(o.order) != 1 || !strings.HasPrefix(o.order[0], "$") {
		return "", nil, false
	}
	return o.order[0], o.vals[o.order[0]], true
}

type scope struct {
	names     map[string]any
	keys      map[string]*ecdh.PrivateKey
	templates *object
	now       func() float64
}

func newScope(given *object, now func() float64) *scope {
	s := &scope{names: map[string]any{}, keys: map[string]*ecdh.PrivateKey{}, templates: newObject(), now: now}
	if given == nil {
		return s
	}
	fresh, _ := given.at("fresh").([]any)
	for _, name := range fresh {
		s.names[jsString(name)] = mint(jsString(name))
	}
	if values, ok := given.at("values").(*object); ok {
		s.templates = values
	}
	keys, _ := given.at("keys").([]any)
	for _, name := range keys {
		pair, err := sealingPair()
		if err != nil {
			fail(err)
		}
		s.keys[jsString(name)] = pair
		public := base64.StdEncoding.EncodeToString(pair.PublicKey().Bytes())
		s.names[jsString(name)] = obj("publicKey", public)
	}
	return s
}

// lookup is a name, or "name/json/pointer" into it.
func (s *scope) lookup(path string) (any, error) {
	parts := strings.Split(path, "/")
	name := parts[0]
	if _, held := s.names[name]; !held {
		if template, ok := s.templates.get(name); ok {
			value, err := s.resolve(template)
			if err != nil {
				return nil, err
			}
			s.names[name] = value
		}
	}
	held, ok := s.names[name]
	if !ok {
		return nil, fmt.Errorf("%s is bound to nothing", name)
	}
	for _, raw := range parts[1:] {
		part := strings.ReplaceAll(strings.ReplaceAll(raw, "~1", "/"), "~0", "~")
		next := any(absent)
		switch x := held.(type) {
		case []any:
			// held[Number(part)], as JavaScript indexes a list.
			if n := toNumber(part); n == float64(int(n)) && n >= 0 && int(n) < len(x) {
				next = x[int(n)]
			}
		case *object:
			next = x.at(part)
		}
		if next == absent {
			return nil, fmt.Errorf("%s names nothing", path)
		}
		held = next
	}
	return held, nil
}

// resolve is a template with every operator in it replaced by its value.
func (s *scope) resolve(template any) (any, error) {
	if name, operand, ok := stepOperator(template); ok {
		return s.apply(name, operand)
	}
	switch x := template.(type) {
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			value, err := s.resolve(item)
			if err != nil {
				return nil, err
			}
			out[i] = value
		}
		return out, nil
	case *object:
		out := newObject()
		for _, k := range x.keys() {
			value, err := s.resolve(x.vals[k])
			if err != nil {
				return nil, err
			}
			if value != nothing {
				out.set(k, value)
			}
		}
		return out, nil
	}
	return template, nil
}

// resolvedBytes is the bytes the operand resolves to.
func (s *scope) resolvedBytes(operand any) ([]byte, error) {
	value, err := s.resolve(operand)
	if err != nil {
		return nil, err
	}
	return decodeBytes(value)
}

func (s *scope) apply(name string, operand any) (any, error) {
	switch name {
	case "$":
		return s.lookup(jsString(operand))
	case "$literal":
		return operand, nil
	case "$maybe":
		if value, err := s.lookup(jsString(operand)); err == nil {
			return value, nil
		}
		return nothing, nil
	case "$repeat":
		list, _ := operand.([]any)
		if len(list) < 2 {
			return nil, fmt.Errorf("$repeat takes a text and a count")
		}
		return strings.Repeat(jsString(list[0]), int(toNumber(list[1]))), nil
	case "$join":
		value, err := s.resolve(operand)
		if err != nil {
			return nil, err
		}
		parts, _ := value.([]any)
		joined := ""
		for _, part := range parts {
			joined += jsString(part)
		}
		return joined, nil
	case "$at":
		at := time.UnixMilli(int64(s.now() + toNumber(operand))).UTC()
		return at.Format("2006-01-02T15:04:05.000Z"), nil
	case "$with", "$jcsSize", "$slice", "$open", "$seal":
		value, err := s.resolve(operand)
		if err != nil {
			return nil, err
		}
		return s.applyResolved(name, value)
	case "$blobName", "$byteLength", "$sha256", "$asText":
		b, err := s.resolvedBytes(operand)
		if err != nil {
			return nil, err
		}
		return fromBytes(name, b), nil
	}
	value, err := s.resolve(operand)
	return obj(name, value), err
}

// fromBytes is what the byte operators make of their bytes.
func fromBytes(name string, b []byte) any {
	switch name {
	case "$blobName":
		return blobName(b)
	case "$byteLength":
		return float64(len(b))
	case "$sha256":
		return sha256Hex(b)
	}
	return decodeText(b)
}

// applyResolved runs the operators that take their whole operand resolved.
func (s *scope) applyResolved(name string, value any) (any, error) {
	switch name {
	case "$with":
		out := newObject()
		parts, _ := value.([]any)
		for _, part := range parts {
			if o, ok := part.(*object); ok {
				for _, k := range o.keys() {
					out.set(k, o.vals[k])
				}
			}
		}
		return out, nil
	case "$jcsSize":
		total := 0
		values, _ := value.([]any)
		for _, one := range values {
			total += len(jcs(one))
		}
		return float64(total), nil
	case "$slice":
		return slice(value)
	case "$open":
		return s.opened(value)
	}
	return s.sealed(value)
}

// slice is Uint8Array.subarray(from, to) of the operand's bytes.
func slice(value any) (any, error) {
	list, _ := value.([]any)
	if len(list) < 2 {
		return nil, fmt.Errorf("$slice takes bytes, a start and an end")
	}
	b, err := decodeBytes(list[0])
	if err != nil {
		return nil, err
	}
	clamp := func(n float64) int {
		i := int(n)
		if i < 0 {
			i += len(b)
		}
		return max(0, min(i, len(b)))
	}
	from, to := clamp(toNumber(list[1])), len(b)
	if len(list) > 2 && list[2] != absent {
		to = clamp(toNumber(list[2]))
	}
	return encodeBytes(b[from:max(from, to)]), nil
}

// opened is an envelope opened with the row's key pair `key`.
func (s *scope) opened(value any) (any, error) {
	o, _ := value.(*object)
	if o == nil {
		o = newObject()
	}
	pair, ok := s.keys[jsString(o.at("key"))]
	if !ok {
		return nil, fmt.Errorf("no key pair %s", jsString(o.at("key")))
	}
	plain, err := openEnvelope(pair, jsString(o.at("envelope")), jsString(o.at("aad")))
	if err != nil {
		return nil, err
	}
	return encodeBytes(plain), nil
}

// sealed is an envelope sealed as `secrets.seal` seals one.
func (s *scope) sealed(value any) (any, error) {
	o, _ := value.(*object)
	if o == nil {
		o = newObject()
	}
	plaintext := o.at("plaintext")
	if plaintext == absent {
		plaintext = nil
	}
	b, err := decodeBytes(plaintext)
	if err != nil {
		return nil, err
	}
	return seal(jsString(o.at("to")), b, jsString(o.at("aad")))
}
