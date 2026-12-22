package codec

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"intx/jsonv"
)

// EncodeJSON writes a value as JSON.
func EncodeJSON(v any) []byte { return jsonv.Canonical(v) }

// DecodeJSON reads the one value of the model bytes hold.
func DecodeJSON(raw []byte) (v any, err error) {
	defer caught(&err)
	if !utf8.Valid(raw) {
		fail(Malformed, "the bytes are not UTF-8")
	}
	r := jsonReader{text: string(raw)}
	v = r.value(0)
	r.space()
	if r.at != len(r.text) {
		fail(Malformed, "more after the value, at byte %d", r.at)
	}
	return v, nil
}

type jsonReader struct {
	text string
	at   int
}

func (r *jsonReader) peek() byte {
	if r.at >= len(r.text) {
		return 0
	}
	return r.text[r.at]
}

func (r *jsonReader) space() {
	for r.at < len(r.text) && strings.IndexByte(" \t\n\r", r.text[r.at]) >= 0 {
		r.at++
	}
}

var numberRE = regexp.MustCompile(`^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?`)

func (r *jsonReader) value(depth int) any {
	r.space()
	switch r.peek() {
	case '{':
		return r.object(deeper(depth))
	case '[':
		return r.array(deeper(depth))
	case '"':
		return r.str()
	}
	for word, value := range map[string]any{"true": true, "false": false, "null": nil} {
		if strings.HasPrefix(r.text[r.at:], word) {
			r.at += len(word)
			return value
		}
	}
	digits := numberRE.FindString(r.text[r.at:])
	if digits == "" {
		fail(Malformed, "no value at byte %d", r.at)
	}
	r.at += len(digits)
	n, _ := strconv.ParseFloat(digits, 64)
	return number(n)
}

// number is a double of the model: finite, and -0 is 0.
func number(n float64) float64 {
	if math.IsInf(n, 0) || math.IsNaN(n) {
		fail(NotInModel, "%v is not a finite number", n)
	}
	if n == 0 {
		return 0
	}
	return n
}

func (r *jsonReader) closes(c byte) bool {
	r.space()
	if r.peek() != c {
		return false
	}
	r.at++
	return true
}

func (r *jsonReader) expect(c byte) {
	if !r.closes(c) {
		fail(Malformed, "no %c at byte %d", c, r.at)
	}
}

func (r *jsonReader) array(depth int) []any {
	r.at++
	items := []any{}
	if r.closes(']') {
		return items
	}
	for {
		items = append(items, r.value(depth))
		if r.closes(']') {
			return items
		}
		r.expect(',')
	}
}

func (r *jsonReader) object(depth int) map[string]any {
	r.at++
	entries := map[string]any{}
	if r.closes('}') {
		return entries
	}
	for {
		r.space()
		if r.peek() != '"' {
			fail(Malformed, "no key at byte %d", r.at)
		}
		key := r.str()
		r.expect(':')
		addEntry(entries, key, r.value(depth))
		if r.closes('}') {
			return entries
		}
		r.expect(',')
	}
}

const plainEscapes = `"\/bfnrt`
const escaped = "\"\\/\b\f\n\r\t"

// str reads a string. An escaped surrogate with no pair makes it no value
// of the model, said once the whole string is known to be JSON.
func (r *jsonReader) str() string {
	r.at++
	var out []byte
	lone := false
	for {
		c := r.peek()
		switch {
		case r.at >= len(r.text):
			fail(Malformed, "an unterminated string")
		case c == '"':
			r.at++
			if lone {
				fail(NotInModel, "a string holds a lone surrogate")
			}
			return string(out)
		case c < 0x20:
			fail(Malformed, "a control character at byte %d", r.at)
		case c != '\\':
			out = append(out, c)
			r.at++
		default:
			r.at++
			if i := strings.IndexByte(plainEscapes, r.peek()); i >= 0 && r.at < len(r.text) {
				out = append(out, escaped[i])
				r.at++
				continue
			}
			unit := r.unit()
			if utf16.IsSurrogate(unit) {
				mark := r.at
				if strings.HasPrefix(r.text[r.at:], `\u`) {
					r.at++
					unit = utf16.DecodeRune(unit, r.unit())
				}
				if utf16.IsSurrogate(unit) || unit == utf8.RuneError {
					lone, r.at = true, mark
					continue
				}
			}
			out = utf8.AppendRune(out, unit)
		}
	}
}

var hex4 = regexp.MustCompile(`^u[0-9a-fA-F]{4}`)

func (r *jsonReader) unit() rune {
	digits := hex4.FindString(r.text[r.at:])
	if digits == "" {
		fail(Malformed, "an escape JSON has not, at byte %d", r.at)
	}
	r.at += len(digits)
	n, _ := strconv.ParseUint(digits[1:], 16, 32)
	return rune(n)
}
