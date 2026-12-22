package jsonv

import (
	"encoding/json"
	"maps"
	"math"
	"slices"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// Canonical is v's canonical text: keys in the order of their UTF-16 code
// units, no space, each number and string spelled as ECMAScript spells it.
func Canonical(v any) []byte { return appendValue(nil, v) }

// Size is the number of bytes of v's canonical text.
func Size(v any) int { return len(Canonical(v)) }

func appendValue(out []byte, v any) []byte {
	switch v := v.(type) {
	case nil:
		return append(out, "null"...)
	case bool:
		return strconv.AppendBool(out, v)
	case string:
		return appendText(out, v)
	case json.Number:
		f, _ := v.Float64()
		return AppendNumber(out, f)
	case float64:
		return AppendNumber(out, v)
	case []any:
		out = append(out, '[')
		for i, item := range v {
			if i > 0 {
				out = append(out, ',')
			}
			out = appendValue(out, item)
		}
		return append(out, ']')
	case map[string]any:
		out = append(out, '{')
		for i, key := range Keys(v) {
			if i > 0 {
				out = append(out, ',')
			}
			out = append(appendText(out, key), ':')
			out = appendValue(out, v[key])
		}
		return append(out, '}')
	}
	// Anything else is a Go value, read as its own JSON.
	of, err := Of(v)
	if err != nil {
		return append(out, "null"...)
	}
	return appendValue(out, of)
}

// AppendNumber spells f as JSON.stringify does: a number with no finite
// value is null, and -0 is 0.
func AppendNumber(out []byte, f float64) []byte {
	switch {
	case math.IsInf(f, 0) || math.IsNaN(f):
		return append(out, "null"...)
	case f == 0:
		return append(out, '0')
	}
	// encoding/json follows ECMAScript's Number::toString.
	b, _ := json.Marshal(f)
	return append(out, b...)
}

// Keys are m's keys in canonical order.
func Keys(m map[string]any) []string {
	return slices.SortedFunc(maps.Keys(m), func(a, b string) int { return slices.Compare(units(a), units(b)) })
}

// units are s's UTF-16 code units, an unpaired surrogate its own.
func units(s string) []uint16 {
	out := make([]uint16, 0, len(s))
	for len(s) > 0 {
		if r, ok := surrogate(s); ok {
			out, s = append(out, uint16(r)), s[3:]
			continue
		}
		r, n := utf8.DecodeRuneInString(s)
		out, s = utf16.AppendRune(out, r), s[n:]
	}
	return out
}

// surrogate reads an unpaired surrogate at the start of s, as Decode
// writes one.
func surrogate(s string) (rune, bool) {
	if len(s) < 3 || s[0] != 0xED || s[1] < 0xA0 {
		return 0, false
	}
	return rune(s[0]&0x0F)<<12 | rune(s[1]&0x3F)<<6 | rune(s[2]&0x3F), true
}

var short = map[byte]string{'\b': `\b`, '\f': `\f`, '\n': `\n`, '\r': `\r`, '\t': `\t`, '"': `\"`, '\\': `\\`}

func appendText(out []byte, s string) []byte {
	const hex = "0123456789abcdef"
	out = append(out, '"')
	for i := 0; i < len(s); i++ {
		c := s[i]
		if escaped, ok := short[c]; ok {
			out = append(out, escaped...)
		} else if c < 0x20 {
			out = append(out, '\\', 'u', '0', '0', hex[c>>4], hex[c&0xF])
		} else if r, ok := surrogate(s[i:]); ok {
			out = append(out, `\u`...)
			out = append(out, strconv.FormatInt(int64(r), 16)...)
			i += 2
		} else {
			out = append(out, c)
		}
	}
	return append(out, '"')
}
