package main

// A JSON Schema 2020-12 validator for the keywords the corpus's schemas use,
// as packages/protocol/src/conformance/validate.ts reads them: a keyword it
// does not know is refused when a schema is loaded, never ignored.

import (
	"encoding/json"
	"fmt"
	"os"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"
)

var known = map[string]bool{}

func init() {
	for _, k := range strings.Fields("$schema $id $defs $comment title description type const enum pattern minLength maxLength minimum maximum exclusiveMinimum exclusiveMaximum items prefixItems minItems maxItems uniqueItems required properties additionalProperties patternProperties propertyNames maxProperties minProperties $ref allOf anyOf oneOf not") {
		known[k] = true
	}
}

type validator struct {
	root    string
	docs    map[string]any
	regexps map[string]*regexp.Regexp
}

func newValidator(root string) *validator {
	return &validator{root: root, docs: map[string]any{}, regexps: map[string]*regexp.Regexp{}}
}

func (v *validator) doc(file string) any {
	if d, ok := v.docs[file]; ok {
		return d
	}
	raw, err := os.ReadFile(path.Join(v.root, file))
	if err != nil {
		panic(fmt.Sprintf("schema %s: %v", file, err))
	}
	var d any
	if err := json.Unmarshal(raw, &d); err != nil {
		panic(fmt.Sprintf("schema %s: %v", file, err))
	}
	checkKnown(d, file)
	v.docs[file] = d
	return d
}

func checkKnown(d any, file string) {
	switch s := d.(type) {
	case []any:
		for _, one := range s {
			checkKnown(one, file)
		}
	case map[string]any:
		for k, val := range s {
			if !known[k] {
				panic(fmt.Sprintf("%s: unknown keyword %s", file, k))
			}
			switch k {
			case "properties", "patternProperties", "$defs":
				for _, sub := range val.(map[string]any) {
					checkKnown(sub, file)
				}
			case "const", "enum", "required":
			default:
				checkKnown(val, file)
			}
		}
	}
}

func pointer(d any, fragment string) any {
	at := d
	for _, raw := range strings.Split(fragment, "/")[1:] {
		key := strings.ReplaceAll(strings.ReplaceAll(raw, "~1", "/"), "~0", "~")
		m, _ := at.(map[string]any)
		at = m[key]
	}
	if at == nil {
		panic("#" + fragment + " names nothing")
	}
	return at
}

// check returns how value breaks the schema at ref ("file#/pointer").
func (v *validator) check(ref string, value any) []string {
	file, fragment, _ := strings.Cut(ref, "#")
	var errs []string
	v.walk(file, pointer(v.doc(file), fragment), value, "", &errs)
	return errs
}

func (v *validator) re(p string) *regexp.Regexp {
	if r, ok := v.regexps[p]; ok {
		return r
	}
	r := regexp.MustCompile(p)
	v.regexps[p] = r
	return r
}

func (v *validator) ok(file string, s, value any) bool {
	var errs []string
	v.walk(file, s, value, "", &errs)
	return len(errs) == 0
}

func (v *validator) walk(file string, schema, value any, at string, errs *[]string) {
	fail := func(why string) { *errs = append(*errs, at+" "+why) }
	switch s := schema.(type) {
	case bool:
		if !s {
			fail("nothing is allowed here")
		}
		return
	case map[string]any:
		if ref, ok := s["$ref"].(string); ok {
			target, fragment, _ := strings.Cut(ref, "#")
			next := file
			if target != "" {
				next = path.Clean(path.Join(path.Dir(file), target))
			}
			v.walk(next, pointer(v.doc(next), fragment), value, at, errs)
		}
		v.typed(s, value, fail)
		v.combined(file, s, value, at, errs, fail)
		switch x := value.(type) {
		case []any:
			v.listed(file, s, x, at, errs, fail)
		case map[string]any:
			v.keyed(file, s, x, at, errs, fail)
		}
	}
}

func typeOf(value any) []string {
	switch x := value.(type) {
	case nil:
		return []string{"null"}
	case bool:
		return []string{"boolean"}
	case string:
		return []string{"string"}
	case float64:
		if x == float64(int64(x)) {
			return []string{"number", "integer"}
		}
		return []string{"number"}
	case []any:
		return []string{"array"}
	default:
		return []string{"object"}
	}
}

func num(s map[string]any, k string) (float64, bool) {
	n, ok := s[k].(float64)
	return n, ok
}

func (v *validator) typed(s map[string]any, value any, fail func(string)) {
	if t, ok := s["type"]; ok {
		wanted := []any{t}
		if list, isList := t.([]any); isList {
			wanted = list
		}
		have := typeOf(value)
		hit := false
		for _, w := range wanted {
			for _, h := range have {
				hit = hit || w == h
			}
		}
		if !hit {
			fail(fmt.Sprintf("is not %v", t))
		}
	}
	if c, ok := s["const"]; ok && !sameJSON(c, value) {
		fail("is not its const")
	}
	if e, ok := s["enum"].([]any); ok {
		hit := false
		for _, one := range e {
			hit = hit || sameJSON(one, value)
		}
		if !hit {
			fail("is none of its enum")
		}
	}
	if str, ok := value.(string); ok {
		if p, ok := s["pattern"].(string); ok && !v.re(p).MatchString(str) {
			fail("does not match " + p)
		}
		n := float64(utf8.RuneCountInString(str))
		if m, ok := num(s, "minLength"); ok && n < m {
			fail("is too short")
		}
		if m, ok := num(s, "maxLength"); ok && n > m {
			fail("is too long")
		}
	}
	if n, ok := value.(float64); ok {
		if m, ok := num(s, "minimum"); ok && n < m {
			fail("is below its minimum")
		}
		if m, ok := num(s, "maximum"); ok && n > m {
			fail("is above its maximum")
		}
		if m, ok := num(s, "exclusiveMinimum"); ok && n <= m {
			fail("is not above its bound")
		}
		if m, ok := num(s, "exclusiveMaximum"); ok && n >= m {
			fail("is not below its bound")
		}
	}
}

func (v *validator) combined(file string, s map[string]any, value any, at string, errs *[]string, fail func(string)) {
	if all, ok := s["allOf"].([]any); ok {
		for _, one := range all {
			v.walk(file, one, value, at, errs)
		}
	}
	if anyOf, ok := s["anyOf"].([]any); ok {
		hit := false
		for _, one := range anyOf {
			hit = hit || v.ok(file, one, value)
		}
		if !hit {
			fail("matches none of anyOf")
		}
	}
	if oneOf, ok := s["oneOf"].([]any); ok {
		n := 0
		for _, one := range oneOf {
			if v.ok(file, one, value) {
				n++
			}
		}
		if n != 1 {
			fail(fmt.Sprintf("matches %d of oneOf, not one", n))
		}
	}
	if not, ok := s["not"]; ok && v.ok(file, not, value) {
		fail("matches not")
	}
}

func (v *validator) listed(file string, s map[string]any, x []any, at string, errs *[]string, fail func(string)) {
	if m, ok := num(s, "minItems"); ok && float64(len(x)) < m {
		fail("has too few items")
	}
	if m, ok := num(s, "maxItems"); ok && float64(len(x)) > m {
		fail("has too many items")
	}
	if s["uniqueItems"] == true {
		for i := range x {
			for j := i + 1; j < len(x); j++ {
				if sameJSON(x[i], x[j]) {
					fail("repeats an item")
				}
			}
		}
	}
	prefix, _ := s["prefixItems"].([]any)
	items, hasItems := s["items"]
	for i, item := range x {
		where := fmt.Sprintf("%s/%d", at, i)
		if i < len(prefix) {
			v.walk(file, prefix[i], item, where, errs)
		} else if hasItems {
			v.walk(file, items, item, where, errs)
		}
	}
}

func (v *validator) keyed(file string, s map[string]any, x map[string]any, at string, errs *[]string, fail func(string)) {
	if m, ok := num(s, "maxProperties"); ok && float64(len(x)) > m {
		fail("has too many keys")
	}
	if m, ok := num(s, "minProperties"); ok && float64(len(x)) < m {
		fail("has too few keys")
	}
	required, _ := s["required"].([]any)
	for _, k := range required {
		if _, ok := x[k.(string)]; !ok {
			fail("lacks " + k.(string))
		}
	}
	props, _ := s["properties"].(map[string]any)
	patterned, _ := s["patternProperties"].(map[string]any)
	rest, hasRest := s["additionalProperties"]
	for k, item := range x {
		where := at + "/" + k
		if names, ok := s["propertyNames"]; ok {
			v.walk(file, names, k, where, errs)
		}
		if p, ok := props[k]; ok {
			v.walk(file, p, item, where, errs)
			continue
		}
		matched := false
		for p, sub := range patterned {
			if v.re(p).MatchString(k) {
				matched = true
				v.walk(file, sub, item, where, errs)
			}
		}
		if !matched && hasRest {
			v.walk(file, rest, item, where, errs)
		}
	}
}
