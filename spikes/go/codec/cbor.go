package codec

import (
	"encoding/binary"
	"encoding/json"
	"math"
	"unicode/utf8"

	"intx/jsonv"
)

const maxSafe = 1<<53 - 1

// EncodeCBOR writes a value as CBOR: definite lengths, each integer in its
// shortest form, every other number a double, keys in canonical order.
func EncodeCBOR(v any) (out []byte, err error) {
	defer caught(&err)
	return appendCBOR(nil, v), nil
}

func appendCBOR(out []byte, v any) []byte {
	switch v := v.(type) {
	case nil:
		return append(out, 0xF6)
	case bool:
		if v {
			return append(out, 0xF5)
		}
		return append(out, 0xF4)
	case json.Number:
		n, _ := v.Float64()
		return appendCBOR(out, n)
	case float64:
		n := number(v)
		switch {
		case n != math.Trunc(n) || math.Abs(n) > maxSafe:
			return binary.BigEndian.AppendUint64(append(out, 0xFB), math.Float64bits(n))
		case n >= 0:
			return appendHead(out, 0, uint64(n))
		}
		return appendHead(out, 1, uint64(-1-n))
	case string:
		if !utf8.ValidString(v) {
			fail(NotInModel, "a lone surrogate is no value of the model")
		}
		return append(appendHead(out, 3, uint64(len(v))), v...)
	case []any:
		out = appendHead(out, 4, uint64(len(v)))
		for _, item := range v {
			out = appendCBOR(out, item)
		}
		return out
	case map[string]any:
		out = appendHead(out, 5, uint64(len(v)))
		for _, key := range jsonv.Keys(v) {
			out = appendCBOR(appendCBOR(out, key), v[key])
		}
		return out
	}
	fail(NotInModel, "%T is no value of the model", v)
	return nil
}

func appendHead(out []byte, major byte, n uint64) []byte {
	kind := major << 5
	switch {
	case n < 24:
		return append(out, kind|byte(n))
	case n <= math.MaxUint8:
		return append(out, kind|24, byte(n))
	case n <= math.MaxUint16:
		return binary.BigEndian.AppendUint16(append(out, kind|25), uint16(n))
	case n <= math.MaxUint32:
		return binary.BigEndian.AppendUint32(append(out, kind|26), uint32(n))
	}
	return binary.BigEndian.AppendUint64(append(out, kind|27), n)
}

// DecodeCBOR reads the one value of the model bytes hold.
func DecodeCBOR(raw []byte) (v any, err error) {
	defer caught(&err)
	r := cborReader{raw}
	v = r.value(0)
	if len(r.rest) > 0 {
		fail(Malformed, "more bytes after the value")
	}
	return v, nil
}

type cborReader struct{ rest []byte }

func (r *cborReader) take(n uint64) []byte {
	if n > uint64(len(r.rest)) {
		fail(Malformed, "the bytes end inside a value")
	}
	out := r.rest[:n]
	r.rest = r.rest[n:]
	return out
}

const indefinite = 31

// argument is the number a head carries; ok is false for an indefinite
// length.
func (r *cborReader) argument(info byte) (n uint64, ok bool) {
	switch {
	case info < 24:
		return uint64(info), true
	case info == 24:
		return uint64(r.take(1)[0]), true
	case info == 25:
		return uint64(binary.BigEndian.Uint16(r.take(2))), true
	case info == 26:
		return uint64(binary.BigEndian.Uint32(r.take(4))), true
	case info == 27:
		return binary.BigEndian.Uint64(r.take(8)), true
	case info != indefinite:
		fail(Malformed, "additional information %d is reserved", info)
	}
	return 0, false
}

func (r *cborReader) length(info byte) (n uint64, ok bool) {
	n, ok = r.argument(info)
	if n > uint64(len(r.rest)) {
		fail(Malformed, "a length runs past the bytes")
	}
	return n, ok
}

func (r *cborReader) value(depth int) any {
	initial := r.take(1)[0]
	info := initial & 0x1F
	switch initial >> 5 {
	case 0, 1:
		return r.integer(initial>>5 == 1, info)
	case 2:
		fail(NotInModel, "a byte string is no value of the model")
	case 3:
		return r.text(info)
	case 4:
		depth = deeper(depth)
		items := []any{}
		r.items(info, func() { items = append(items, r.value(depth)) })
		return items
	case 5:
		depth = deeper(depth)
		entries := map[string]any{}
		r.items(info, func() {
			key, ok := r.value(depth).(string)
			if !ok {
				fail(NotInModel, "a key that is not a string is no value of the model")
			}
			addEntry(entries, key, r.value(depth))
		})
		return entries
	case 6:
		fail(NotInModel, "a tag is no value of the model")
	}
	return r.simple(info)
}

// integer reads an integer a double holds exactly.
func (r *cborReader) integer(negative bool, info byte) float64 {
	n, ok := r.argument(info)
	if !ok {
		fail(Malformed, "an integer has no indefinite length")
	}
	double := float64(n)
	exact := double < 1<<64 && uint64(double) == n
	if negative {
		// The value is -1-n, exact when n+1 is.
		double = float64(n + 1)
		exact = n != math.MaxUint64 && double < 1<<64 && uint64(double) == n+1
		if n == math.MaxUint64 {
			double, exact = 1<<64, true
		}
		double = -double
	}
	if !exact {
		fail(NotInModel, "an integer no double holds is no value of the model")
	}
	return number(double)
}

func (r *cborReader) text(info byte) string {
	n, ok := r.length(info)
	if ok {
		chunk := r.take(n)
		if !utf8.Valid(chunk) {
			fail(Malformed, "a text string is not UTF-8")
		}
		return string(chunk)
	}
	joined := ""
	for {
		initial := r.take(1)[0]
		if initial == 0xFF {
			return joined
		}
		if initial>>5 != 3 || initial&0x1F == indefinite {
			fail(Malformed, "an indefinite string holds a chunk that is not a definite text string")
		}
		joined += r.text(initial & 0x1F)
	}
}

func (r *cborReader) items(info byte, read func()) {
	n, ok := r.length(info)
	if ok {
		for range n {
			read()
		}
		return
	}
	for len(r.rest) == 0 || r.rest[0] != 0xFF {
		read()
	}
	r.rest = r.rest[1:]
}

func (r *cborReader) simple(info byte) any {
	switch info {
	case 20:
		return false
	case 21:
		return true
	case 22:
		return nil
	case 25:
		return number(half(binary.BigEndian.Uint16(r.take(2))))
	case 26:
		return number(float64(math.Float32frombits(binary.BigEndian.Uint32(r.take(4)))))
	case 27:
		return number(math.Float64frombits(binary.BigEndian.Uint64(r.take(8))))
	case indefinite:
		fail(Malformed, "a break outside an indefinite length")
	}
	fail(NotInModel, "simple value %d is no value of the model", info)
	return nil
}

// half reads a 16-bit float.
func half(bits uint16) float64 {
	exp, frac := int(bits>>10&0x1F), float64(bits&0x3FF)
	var n float64
	switch exp {
	case 0:
		n = math.Ldexp(frac, -24)
	case 31:
		n = math.Inf(1)
		if frac != 0 {
			n = math.NaN()
		}
	default:
		n = math.Ldexp(1024+frac, exp-25)
	}
	if bits>>15 == 1 {
		return -n
	}
	return n
}
