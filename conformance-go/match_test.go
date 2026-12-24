package main

// The matching rule's operator table (match/operators.jsonl), which
// match.ts is held to as well (packages/protocol/src/__tests__/
// conformance-operators.test.ts): each row matches or not as it says, and
// an unknown operator refuses the row, on the pure rows' matcher (values as
// encoding/json decodes them) and on the stepped runner's (keys in order).

import (
	"encoding/json"
	"path"
	"strings"
	"testing"
)

func judgedPlain(given map[string]any) any {
	m := &matcher{exact: given["matching"] == "exact", bindings: map[string]any{}}
	miss := m.match(given["expected"], given["actual"], "")
	if strings.HasPrefix(miss, "unknown operator") {
		return map[string]any{"refused": map[string]any{"code": "unknown-operator"}}
	}
	return map[string]any{"matches": miss == ""}
}

func judgedStepped(given *object) any {
	s := newScope(nil, func() float64 { return 0 })
	w := walker{exact: given.at("matching") == "exact", bindings: map[string]any{}}
	var err error
	func() {
		defer func() {
			if p, ok := recover().(matchPanic); ok {
				err = jsError(string(p))
			}
		}()
		want, prepErr := s.prepared(given.at("expected"))
		if prepErr != nil {
			err = prepErr
			return
		}
		if found := w.walk(want, given.at("actual"), ""); found != nil {
			err = jsError(found.why)
		}
	}()
	if err != nil && strings.HasPrefix(err.Error(), "unknown operator") {
		return map[string]any{"refused": map[string]any{"code": "unknown-operator"}}
	}
	return map[string]any{"matches": err == nil}
}

type jsError string

func (e jsError) Error() string { return string(e) }

func TestMatchersHoldTheOperatorTable(t *testing.T) {
	file := path.Join("../packages/protocol/src/conformance", "match/operators.jsonl")
	ordered := steppedRows(file)
	for i, one := range rowsOf(file) {
		row := one.value
		want, _ := json.Marshal(row["answer"])
		given, _ := row["given"].(map[string]any)
		plainGot, _ := json.Marshal(judgedPlain(given))
		steppedGot, _ := json.Marshal(judgedStepped(ordered[i].at("given").(*object)))
		if string(plainGot) != string(want) {
			t.Errorf("%v (pure rows' matcher): answered %s, not %s", row["id"], plainGot, want)
		}
		if string(steppedGot) != string(want) {
			t.Errorf("%v (stepped matcher): answered %s, not %s", row["id"], steppedGot, want)
		}
	}
}
