// Package jsonv reads and writes JSON values as the protocol means them:
// every number the double nearest it, a string any sequence of UTF-16 code
// units, and one canonical text per value (RFC 8785).
package jsonv

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// Decode reads one JSON value into maps, slices, strings, json.Numbers,
// bools and nil. It differs from encoding/json in one thing: an escaped
// surrogate with no pair stays that surrogate, encoded as UTF-8 would were
// it allowed, where encoding/json writes U+FFFD and so another value.
func Decode(raw []byte) (any, error) {
	if !json.Valid(raw) {
		var v any
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		return nil, errors.New("not JSON")
	}
	d := decoder{raw: raw}
	return d.value(), nil
}

// decoder walks text already known to be valid, so it checks nothing.
type decoder struct {
	raw []byte
	at  int
}

func (d *decoder) space() {
	for d.at < len(d.raw) {
		switch d.raw[d.at] {
		case ' ', '\t', '\n', '\r', ',', ':':
			d.at++
		default:
			return
		}
	}
}

func (d *decoder) value() any {
	d.space()
	switch c := d.raw[d.at]; c {
	case '{':
		d.at++
		out := map[string]any{}
		for d.space(); d.raw[d.at] != '}'; d.space() {
			key := d.text()
			out[key] = d.value()
		}
		d.at++
		return out
	case '[':
		d.at++
		out := []any{}
		for d.space(); d.raw[d.at] != ']'; d.space() {
			out = append(out, d.value())
		}
		d.at++
		return out
	case '"':
		return d.text()
	case 't':
		d.at += len("true")
		return true
	case 'f':
		d.at += len("false")
		return false
	case 'n':
		d.at += len("null")
		return nil
	}
	return d.number()
}

func (d *decoder) number() json.Number {
	start := d.at
	for d.at < len(d.raw) {
		c := d.raw[d.at]
		if (c < '0' || c > '9') && c != '-' && c != '+' && c != '.' && c != 'e' && c != 'E' {
			break
		}
		d.at++
	}
	return json.Number(d.raw[start:d.at])
}

var escapes = map[byte]byte{'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t', '"': '"', '\\': '\\', '/': '/'}

func (d *decoder) text() string {
	d.at++
	var out []byte
	for {
		c := d.raw[d.at]
		d.at++
		switch {
		case c == '"':
			return string(out)
		case c != '\\':
			out = append(out, c)
		case d.raw[d.at] != 'u':
			out = append(out, escapes[d.raw[d.at]])
			d.at++
		default:
			out = appendUnit(out, d.unit(), d)
		}
	}
}

// unit reads the four digits after a \u.
func (d *decoder) unit() rune {
	n, _ := strconv.ParseUint(string(d.raw[d.at+1:d.at+5]), 16, 32)
	d.at += 5
	return rune(n)
}

func appendUnit(out []byte, r rune, d *decoder) []byte {
	if !utf16.IsSurrogate(r) {
		return utf8.AppendRune(out, r)
	}
	if d.at+6 <= len(d.raw) && d.raw[d.at] == '\\' && d.raw[d.at+1] == 'u' {
		mark := d.at
		d.at++
		if pair := utf16.DecodeRune(r, d.unit()); pair != utf8.RuneError {
			return utf8.AppendRune(out, pair)
		}
		d.at = mark
	}
	return append(out, 0xE0|byte(r>>12), 0x80|byte(r>>6)&0x3F, 0x80|byte(r)&0x3F)
}

// Of is v as a JSON value, by its own JSON.
func Of(v any) (any, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return Decode(raw)
}

// Into reads a JSON value into a Go one.
func Into(v, out any) error {
	raw := Canonical(v)
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("%s: %w", raw, err)
	}
	return nil
}
