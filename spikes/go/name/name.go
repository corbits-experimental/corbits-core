// Package name holds the protocol's one grammar for what a person types
// : a name, a pattern of names, and an access word
// and its patterns, with the reason each is refused and the matchers.
package name

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
)

// Reason is why a name, a pattern or a word is refused: a NameReason.
type Reason string

const (
	Empty             Reason = "empty"
	TooLong           Reason = "too-long"
	EmptySegment      Reason = "empty-segment"
	Wildcard          Reason = "wildcard"
	Uppercase         Reason = "uppercase"
	Character         Reason = "character"
	WildcardInSegment Reason = "wildcard-in-segment"
	WildcardNotLast   Reason = "wildcard-not-last"
	NoKind            Reason = "no-kind"
	Kind              Reason = "kind"
	NotAnID           Reason = "not-an-id"
)

// MaxCharacters is the most characters a name may hold.
const MaxCharacters = 100

var says = map[Reason]string{
	Empty:             "it is empty",
	TooLong:           "it is over 100 characters",
	EmptySegment:      "it has an empty segment: a leading, trailing or doubled /",
	Wildcard:          "it holds a *, which only a pattern may",
	Uppercase:         "it holds an uppercase letter, and names are lowercase",
	Character:         "it holds a character other than a-z, 0-9, - and /",
	WildcardInSegment: "a * stands alone, as the whole pattern or its last segment (P/*)",
	WildcardNotLast:   "only the last segment may be *",
	NoKind:            "it has no kind: a word is kind:value",
	Kind:              "its kind is not a lowercase letter and up to 31 more of a-z, 0-9 and -",
	NotAnID:           "its value is not an id: 1 to 128 letters, digits, _ and -",
}

// Refusal is a NameRefusal: the reason and a sentence that says it.
type Refusal struct {
	Reason  Reason
	Message string
}

func (r *Refusal) Error() string { return r.Message }

// userInfo is the user name and password of a URL or an address, which no
// message repeats: a caller may have put a credential there.
var userInfo = regexp.MustCompile(`(^|//)[^/]*@`)

func refused(grammar, value string, reason Reason) *Refusal {
	var quoted bytes.Buffer
	enc := json.NewEncoder(&quoted)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(userInfo.ReplaceAllString(value, "$1...@"))
	return &Refusal{Reason: reason, Message: strings.TrimSpace(quoted.String()) + " is not a " + grammar + ": " + says[reason]}
}

var (
	namePattern = regexp.MustCompile(`^[a-z0-9-]+(?:/[a-z0-9-]+)*$`)
	kindPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

// nameReason judges length last: a name holding a character no name may
// is refused for that, and once every character is ASCII its length in
// characters is its length in bytes.
func nameReason(v string) Reason {
	switch {
	case v == "":
		return Empty
	case strings.HasPrefix(v, "/") || strings.HasSuffix(v, "/") || strings.Contains(v, "//"):
		return EmptySegment
	case strings.Contains(v, "*"):
		return Wildcard
	case strings.ContainsFunc(v, func(r rune) bool { return r >= 'A' && r <= 'Z' }):
		return Uppercase
	case !namePattern.MatchString(v):
		return Character
	case len(v) > MaxCharacters:
		return TooLong
	}
	return ""
}

// patternReason reads *, a name, or a name and /*.
func patternReason(v string) Reason {
	if v == "*" {
		return ""
	}
	segments := strings.Split(v, "/")
	at := -1
	for i, s := range segments {
		if strings.Contains(s, "*") {
			at = i
			break
		}
	}
	switch {
	case at == -1:
		return nameReason(v)
	case segments[at] != "*":
		return WildcardInSegment
	case at != len(segments)-1:
		return WildcardNotLast
	}
	under := strings.Join(segments[:at], "/")
	if under == "" {
		return EmptySegment
	}
	return nameReason(under)
}

// IsID says whether v is a run, step or sidecar id: 1 to 128 of a-z, A-Z,
// 0-9, _ and -.
func IsID(v string) bool { return idPattern.MatchString(v) }

// IsName says whether v is a name.
func IsName(v string) bool { return nameReason(v) == "" }

// NameRefusal says why v is no name, or nil.
func NameRefusal(v string) *Refusal {
	if r := nameReason(v); r != "" {
		return refused("name", v, r)
	}
	return nil
}

// PatternRefusal says why v is no pattern, or nil.
func PatternRefusal(v string) *Refusal {
	if r := patternReason(v); r != "" {
		return refused("pattern", v, r)
	}
	return nil
}

// MatchName says whether pattern covers name: * every name, a name itself,
// P/* every name strictly under P. A refused pattern or name is covered by
// nothing.
func MatchName(pattern, name string) bool {
	if !IsName(name) || patternReason(pattern) != "" {
		return false
	}
	switch {
	case pattern == "*":
		return true
	case strings.HasSuffix(pattern, "/*"):
		return strings.HasPrefix(name, pattern[:len(pattern)-1])
	}
	return pattern == name
}

// Word is an access word read: kind:value, and a director word's pool.
type Word struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
	Pool  string `json:"pool,omitzero"`
}

// value is what a kind's value holds; a kind the protocol does not word
// holds the caller's own value, matched only whole.
type value int

const (
	opaque value = iota
	aName
	pooled
	anID
)

var kinds = map[string]value{"agent": aName, "workflow": aName, "director": pooled, "run": anID}

// split reads kind:value, and a director word's @pool; hasPool says an @
// was there, so an empty pool is one.
func split(w string) (word Word, hasPool, ok bool) {
	kind, rest, ok := strings.Cut(w, ":")
	if !ok {
		return Word{}, false, false
	}
	if kinds[kind] == pooled {
		if v, pool, found := strings.Cut(rest, "@"); found {
			return Word{Kind: kind, Value: v, Pool: pool}, true, true
		}
	}
	return Word{Kind: kind, Value: rest}, false, true
}

func valueReason(of value, v string, pattern bool) Reason {
	if of == aName || of == pooled {
		if pattern {
			return patternReason(v)
		}
		return nameReason(v)
	}
	switch {
	case pattern && v == "*":
		return ""
	case v == "":
		return Empty
	case strings.Contains(v, "*") && pattern:
		return WildcardInSegment
	case strings.Contains(v, "*"):
		return Wildcard
	case of == anID && !idPattern.MatchString(v):
		return NotAnID
	}
	return ""
}

func wordReason(v string, pattern bool) Reason {
	if pattern && v == "*" {
		return ""
	}
	w, hasPool, ok := split(v)
	switch {
	case !ok:
		return NoKind
	case !kindPattern.MatchString(w.Kind):
		return Kind
	}
	if r := valueReason(kinds[w.Kind], w.Value, pattern); r != "" {
		return r
	}
	if hasPool {
		return valueReason(aName, w.Pool, pattern)
	}
	return ""
}

// ParseWord reads an access word, or says why it is none.
func ParseWord(v string) (Word, *Refusal) {
	if r := wordReason(v, false); r != "" {
		return Word{}, refused("word", v, r)
	}
	w, _, _ := split(v)
	return w, nil
}

// WordPatternRefusal says why v is no word pattern, or nil.
func WordPatternRefusal(v string) *Refusal {
	if r := wordReason(v, true); r != "" {
		return refused("word pattern", v, r)
	}
	return nil
}

// MatchWord says whether pattern covers word. A director pattern without
// @ covers only words in no pool; @* covers every pool.
func MatchWord(pattern, word string) bool {
	w, refusal := ParseWord(word)
	if refusal != nil || WordPatternRefusal(pattern) != nil {
		return false
	}
	if pattern == "*" {
		return true
	}
	want, wantPool, _ := split(pattern)
	if want.Kind != w.Kind {
		return false
	}
	switch of := kinds[w.Kind]; of {
	case opaque, anID:
		return want.Value == "*" || want.Value == w.Value
	}
	if !MatchName(want.Value, w.Value) {
		return false
	}
	if !wantPool {
		return w.Pool == ""
	}
	return w.Pool != "" && MatchName(want.Pool, w.Pool)
}
