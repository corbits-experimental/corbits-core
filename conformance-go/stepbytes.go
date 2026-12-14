package main

// Bytes as a conversation writes them (stepped/bytes.ts): {"hex"},
// {"utf8"}, {"base64"}, or {"fill": n, "offset"?: o}, n bytes whose byte i
// is (o + i) mod 251. A testee is always sent, and always answers,
// {"base64"}. Also the sizes and digests the request operators compute:
// a value's JCS length (RFC 8785) and a blob's name.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

const fillPeriod = 251

// onlyKeys reports whether every key of o is one of keys.
func onlyKeys(o *object, keys ...string) bool {
	for _, k := range o.order {
		if !slices.Contains(keys, k) {
			return false
		}
	}
	return true
}

func isBytes(v any) bool {
	o, ok := v.(*object)
	if !ok {
		return false
	}
	one := func(k string) bool {
		_, isString := o.at(k).(string)
		return isString && onlyKeys(o, k)
	}
	_, filled := o.at("fill").(float64)
	return one("hex") || one("utf8") || one("base64") || (filled && onlyKeys(o, "fill", "offset"))
}

func decodeBytes(v any) ([]byte, error) {
	if !isBytes(v) {
		return nil, fmt.Errorf("not bytes: %s", text(v))
	}
	o := v.(*object)
	// A malformed encoding fails the step with the words Bun's Uint8Array
	// uses, which the reference runner reports.
	if s, ok := o.at("hex").(string); ok {
		if len(s)%2 != 0 {
			return nil, errors.New("Uint8Array.fromHex requires a string of even length")
		}
		b, err := hex.DecodeString(s)
		if err != nil {
			err = errors.New(`Uint8Array.prototype.fromHex requires a string containing only "0123456789abcdefABCDEF"`)
		}
		return b, err
	}
	if s, ok := o.at("utf8").(string); ok {
		return []byte(s), nil
	}
	if s, ok := o.at("base64").(string); ok {
		// Uint8Array.fromBase64 skips ASCII whitespace and takes a last
		// chunk without its padding.
		s = strings.Join(strings.Fields(s), "")
		b, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(s, "="))
		if err != nil {
			err = errors.New("Uint8Array.fromBase64 requires a valid base64 string")
		}
		return b, err
	}
	offset := 0.0
	if n, ok := o.at("offset").(float64); ok {
		offset = n
	}
	n := int(o.at("fill").(float64))
	out := make([]byte, n)
	for i := range out {
		out[i] = byte((int(offset) + i) % fillPeriod)
	}
	return out, nil
}

func encodeBytes(b []byte) *object {
	return obj("base64", base64.StdEncoding.EncodeToString(b))
}

// canonicalChunks is a put's bytes as a stream: chunks and how it ends.
func canonicalChunks(v any) (*object, error) {
	if o, ok := v.(*object); ok {
		if list, ok := o.at("chunks").([]any); ok {
			end := "close"
			if o.at("end") == "error" {
				end = "error"
			}
			chunks := []any{}
			for _, one := range list {
				b, err := decodeBytes(one)
				if err != nil {
					return nil, err
				}
				chunks = append(chunks, encodeBytes(b))
			}
			return obj("chunks", chunks, "end", end), nil
		}
	}
	b, err := decodeBytes(v)
	if err != nil {
		return nil, err
	}
	return obj("chunks", []any{encodeBytes(b)}, "end", "close"), nil
}

// canonicalBytes rewrites every byte encoding in v as {"base64"}.
func canonicalBytes(v any) (any, error) {
	if isBytes(v) {
		b, err := decodeBytes(v)
		return encodeBytes(b), err
	}
	var err error
	switch x := v.(type) {
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			if out[i], err = canonicalBytes(item); err != nil {
				return nil, err
			}
		}
		return out, nil
	case *object:
		out := newObject()
		for _, k := range x.keys() {
			item, err := canonicalBytes(x.vals[k])
			if err != nil {
				return nil, err
			}
			out.set(k, item)
		}
		return out, nil
	}
	return v, nil
}

// jcs is v's RFC 8785 text: keys sorted by UTF-16 code units.
func jcs(v any) string {
	switch x := v.(type) {
	case []any:
		parts := make([]string, len(x))
		for i, item := range x {
			parts[i] = jcs(item)
		}
		return "[" + strings.Join(parts, ",") + "]"
	case *object:
		keys := []string{}
		for _, k := range x.order {
			if x.vals[k] != absent {
				keys = append(keys, k)
			}
		}
		slices.SortFunc(keys, func(a, b string) int {
			return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
		})
		parts := make([]string, len(keys))
		for i, k := range keys {
			parts[i] = text(k) + ":" + jcs(x.vals[k])
		}
		return "{" + strings.Join(parts, ",") + "}"
	}
	if s, ok := stringify(v); ok {
		return s
	}
	return "null"
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// blobName is what a blob's stored bytes are named by.
func blobName(b []byte) string { return "sha256-" + sha256Hex(b) }

// decodeText is TextDecoder's decode: a leading BOM dropped, each
// malformed byte a replacement character.
func decodeText(b []byte) string {
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		b = b[3:]
	}
	var out strings.Builder
	for len(b) > 0 {
		r, size := utf8.DecodeRune(b)
		out.WriteRune(r)
		b = b[size:]
	}
	return out.String()
}
