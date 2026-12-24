package main

// Each golden log replayed as a row (rule fixture.logs): the testee folds
// golden/<log>.jsonl under subject run.replay, answering for each event its
// seq, whether it is a legal transition, and the state after it; the answer
// must be states/<log>.jsonl exactly, each event legal and each state's
// head its event's seq.

import (
	"encoding/json"
	"path"
	"strings"
)

func replayLines(corpus string, m manifest, t *testee, preferBuiltin bool, typeOf func(string, any) bool, emit func(any)) []line {
	rules := []string{"fixture.logs", "view.head", "view.data.json"}
	var lines []line
	for _, file := range m.Files {
		if file.Family != "states" {
			continue
		}
		name := strings.TrimSuffix(strings.TrimPrefix(file.Path, "states/"), ".jsonl")
		l := line{Row: "states/" + name, Rules: rules}
		events := []json.RawMessage{}
		for _, event := range rowsOf(path.Join(corpus, "golden", name+".jsonl")) {
			events = append(events, event.text)
		}
		want := []any{}
		for _, s := range rowsOf(path.Join(corpus, file.Path)) {
			state, _ := s.value["state"].(map[string]any)
			state["head"] = s.value["seq"]
			want = append(want, map[string]any{"seq": s.value["seq"], "legal": true, "state": state})
		}
		given, _ := json.Marshal(map[string]any{"events": events})
		got, skip := answer(t, preferBuiltin, "run.replay", given)
		miss := ""
		if skip == "" {
			mt := &matcher{exact: true, bindings: map[string]any{}, typeOf: typeOf}
			miss = mt.match(want, got, "")
		}
		switch {
		case skip != "":
			l.Result, l.Reason = "skipped", skip
		case miss != "":
			l.Result, l.Reason = "fail", miss
		default:
			l.Result = "pass"
		}
		lines = append(lines, l)
		emit(l)
	}
	return lines
}
