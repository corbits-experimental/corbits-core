package main

// The executor scenarios as rows (rules scenario.row and scenario.row.compare): each scenario file is
// asked of an executor testee (--executor), an executor given a scripted
// world, with the scenario's world, and what it answers is compared with
// the scenario's expect by the corpus's matching rule. Without
// --executor every scenario is skipped.

import (
	"encoding/json"
	"flag"
	"path"
	"strings"
)

var executorCommand = flag.String("executor", "", "an executor testee process to run the scenarios against")

// worldOf is the scenario without what it expects: no id, rule, rules
// or expect, and each run step without its result; the rest as written.
func worldOf(text []byte) json.RawMessage {
	var scenario map[string]json.RawMessage
	_ = json.Unmarshal(text, &scenario)
	world := map[string]any{}
	for k, v := range scenario {
		switch k {
		case "id", "rule", "rules", "expect":
		default:
			world[k] = v
		}
	}
	steps := []any{}
	var list []map[string]json.RawMessage
	_ = json.Unmarshal(scenario["steps"], &list)
	for _, step := range list {
		if run, ok := step["run"]; ok {
			steps = append(steps, map[string]any{"run": run})
		} else {
			steps = append(steps, step)
		}
	}
	world["steps"] = steps
	given, _ := json.Marshal(world)
	return given
}

type part struct {
	name  string
	want  any
	exact bool
}

// expectedParts says what each part of the answer must match: lists
// exactly, the calls a set whose entries match on the fields each names.
func expectedParts(scenario map[string]any) []part {
	expect, _ := scenario["expect"].(map[string]any)
	results := []any{}
	list, _ := scenario["steps"].([]any)
	for _, step := range list {
		if s, _ := step.(map[string]any); s["run"] != nil {
			results = append(results, s["result"])
		}
	}
	parts := []part{{"results", results, true}, {"log", expect["log"], true}}
	if calls, ok := expect["calls"].([]any); ok {
		set := []any{}
		for _, call := range calls {
			named := map[string]any{}
			for k, v := range call.(map[string]any) {
				named[k] = map[string]any{"$exact": v}
			}
			set = append(set, named)
		}
		parts = append(parts, part{"calls", map[string]any{"$set": set}, false})
	}
	for _, name := range []string{"releases", "inbox"} {
		if want, ok := expect[name]; ok {
			parts = append(parts, part{name, want, true})
		}
	}
	return parts
}

// misses lists every way an answer strays from its scenario: the problems
// its world recorded, then each part that does not match.
func misses(scenario map[string]any, got any, typeOf func(string, any) bool) []string {
	answer, _ := got.(map[string]any)
	problems, ok := answer["problems"].([]any)
	if !ok {
		return []string{"answered no scenario: " + show(got)}
	}
	out := stringsOf(problems)
	for _, p := range expectedParts(scenario) {
		have, held := answer[p.name]
		if !held {
			have = missing
		}
		mt := &matcher{exact: p.exact, bindings: map[string]any{}, typeOf: typeOf}
		if miss := mt.match(p.want, have, ""); miss != "" {
			out = append(out, p.name+" "+miss)
		}
	}
	return out
}

func scenarioLines(corpus string, m manifest, v *validator, typeOf func(string, any) bool, emit func(any)) []line {
	var t *testee
	if *executorCommand != "" {
		started, err := startTestee(*executorCommand)
		if err != nil {
			fail(err)
		}
		t = started
		defer t.close()
	}
	var lines []line
	for _, file := range m.Files {
		if file.Family != "scenario" {
			continue
		}
		var scenario map[string]any
		text := readJSON(path.Join(corpus, file.Path), &scenario)
		l := line{Row: strings.TrimSuffix(file.Path, ".json"), Rules: stringsOf(scenario["rules"])}
		var broken []string
		for _, schema := range file.Schemas {
			broken = append(broken, v.check(schema, scenario)...)
		}
		switch {
		case len(broken) > 0:
			l.Result, l.Reason = "fail", "the scenario breaks its schema: "+strings.Join(broken, "; ")
		case t == nil:
			l.Result, l.Reason = "skipped", "no --executor testee"
		default:
			got, skip := answer(t, false, "executor.scenario", worldOf(text))
			found := misses(scenario, got, typeOf)
			switch {
			case skip != "":
				l.Result, l.Reason = "skipped", skip
			case len(found) > 0:
				l.Result, l.Reason = "fail", strings.Join(found, "; ")
			default:
				l.Result = "pass"
			}
		}
		lines = append(lines, l)
		emit(l)
	}
	return lines
}
