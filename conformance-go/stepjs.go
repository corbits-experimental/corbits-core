package main

// JavaScript's conversions of a value to a string, a number and a length,
// which the TypeScript runner applies to what a row holds, so a row that
// holds an unexpected kind of value is read here as it is read there.

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
)

// jsString is String(v).
func jsString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		switch {
		case math.IsNaN(x):
			return "NaN"
		case math.IsInf(x, 1):
			return "Infinity"
		case math.IsInf(x, -1):
			return "-Infinity"
		}
		return numberJS(x, "")
	case nil:
		return "null"
	case absentT:
		return "undefined"
	case []any:
		parts := make([]string, len(x))
		for i, item := range x {
			if item != nil && item != absent {
				parts[i] = jsString(item)
			}
		}
		return strings.Join(parts, ",")
	case *object:
		return "[object Object]"
	}
	return fmt.Sprint(v)
}

// toNumber is Number(v), for the values a row can hold.
func toNumber(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0
		}
		if n, err := strconv.ParseFloat(s, 64); err == nil {
			return n
		}
	}
	return math.NaN()
}

// utf16Len is a string's length as JavaScript counts it.
func utf16Len(s string) int { return len(utf16.Encode([]rune(s))) }
