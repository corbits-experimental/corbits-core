package main

// JSON as JavaScript holds it, for the stepped runner, whose report must be
// the TypeScript runner's line for line: a failure message quotes values
// with JSON.stringify, so objects keep their keys in JavaScript's order
// (array-index keys ascending, then the rest as first written), and numbers
// and strings are written as ECMAScript writes them.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// object is a JSON object in JavaScript's key order.
type object struct {
	order []string
	vals  map[string]any
}

// absentT stands for undefined: a key an object does not hold.
type absentT struct{}

var absent = absentT{}

func newObject() *object { return &object{vals: map[string]any{}} }

func (o *object) get(k string) (any, bool) {
	v, ok := o.vals[k]
	return v, ok
}

// at is the value under k, or absent.
func (o *object) at(k string) any {
	if v, ok := o.vals[k]; ok {
		return v
	}
	return absent
}

func (o *object) set(k string, v any) *object {
	if _, ok := o.vals[k]; !ok {
		o.order = append(o.order, k)
	}
	o.vals[k] = v
	return o
}

// keys lists the keys as Object.keys does.
func (o *object) keys() []string {
	var index, rest []string
	for _, k := range o.order {
		if isIndexKey(k) {
			index = append(index, k)
		} else {
			rest = append(rest, k)
		}
	}
	slices.SortFunc(index, func(a, b string) int {
		x, _ := strconv.ParseUint(a, 10, 64)
		y, _ := strconv.ParseUint(b, 10, 64)
		return int(x) - int(y)
	})
	return append(index, rest...)
}

func isIndexKey(k string) bool {
	n, err := strconv.ParseUint(k, 10, 32)
	return err == nil && n < math.MaxUint32 && strconv.FormatUint(n, 10) == k
}

// obj builds an object from key, value pairs in order.
func obj(pairs ...any) *object {
	o := newObject()
	for i := 0; i+1 < len(pairs); i += 2 {
		o.set(pairs[i].(string), pairs[i+1])
	}
	return o
}

// parseJS reads one JSON text as JSON.parse would.
func parseJS(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	v, err := decodeValue(dec)
	if err == nil && dec.More() {
		err = fmt.Errorf("more than one value")
	}
	return v, err
}

func decodeValue(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch tok {
	case json.Delim('['):
		list := []any{}
		for dec.More() {
			item, err := decodeValue(dec)
			if err != nil {
				return nil, err
			}
			list = append(list, item)
		}
		_, err = dec.Token()
		return list, err
	case json.Delim('{'):
		o := newObject()
		for dec.More() {
			k, err := dec.Token()
			if err != nil {
				return nil, err
			}
			item, err := decodeValue(dec)
			if err != nil {
				return nil, err
			}
			o.set(k.(string), item)
		}
		_, err = dec.Token()
		return o, err
	}
	return tok, nil
}

// stringify is JSON.stringify; ok is false where it answers undefined.
func stringify(v any) (string, bool) {
	var b strings.Builder
	if !writeJS(&b, v) {
		return "", false
	}
	return b.String(), true
}

// text is stringify for a value known to be JSON.
func text(v any) string {
	s, _ := stringify(v)
	return s
}

func writeJS(b *strings.Builder, v any) bool {
	switch x := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		b.WriteString(strconv.FormatBool(x))
	case float64:
		b.WriteString(numberJS(x, "null"))
	case string:
		quoteJS(b, x)
	case []any:
		b.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			if !writeJS(b, item) {
				b.WriteString("null")
			}
		}
		b.WriteByte(']')
	case *object:
		writeObject(b, x)
	default:
		return false
	}
	return true
}

func writeObject(b *strings.Builder, o *object) {
	b.WriteByte('{')
	first := true
	for _, k := range o.keys() {
		var item strings.Builder
		if !writeJS(&item, o.vals[k]) {
			continue
		}
		if !first {
			b.WriteByte(',')
		}
		first = false
		quoteJS(b, k)
		b.WriteByte(':')
		b.WriteString(item.String())
	}
	b.WriteByte('}')
}

// numberJS writes a number as String(n) does; Go's JSON encoder already
// formats floats as ECMAScript does, and ifNaN is what NaN and the
// infinities write as.
func numberJS(n float64, ifNaN string) string {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return ifNaN
	}
	if n == 0 {
		return "0"
	}
	raw, _ := json.Marshal(n)
	return string(raw)
}

func quoteJS(b *strings.Builder, s string) {
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(b, `\u%04x`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
}

// plain is v as encoding/json decodes it, for the schema validator.
func plain(v any) any {
	switch x := v.(type) {
	case *object:
		m := map[string]any{}
		for k, item := range x.vals {
			m[k] = plain(item)
		}
		return m
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = plain(item)
		}
		return out
	}
	return v
}
