// A row runner for the corpus's pure rows, written in Go with nothing but
// its standard library, to show the corpus needs no TypeScript to read. It
// reads manifest.json, refuses a row breaking its file's schemas, runs each
// row of each `pure` and `adapter` file against a testee process (--testee) or its own Go
// subjects (--builtin), matches by the corpus's matching rule, and prints
// the report: a header, one line per row, a summary by rule. Exit 1 on a
// failing row.
//
// Usage: go run . --corpus <conformance dir> [--testee "<command>"] [--builtin]
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path"
	"strings"
)

type manifestFile struct {
	Path     string   `json:"path"`
	Family   string   `json:"family"`
	Schemas  []string `json:"schemas"`
	Subject  string   `json:"subject"`
	Matching string   `json:"matching"`
}

type manifest struct {
	Format    int            `json:"format"`
	Protocol  string         `json:"protocol"`
	Operators int            `json:"operators"`
	Files     []manifestFile `json:"files"`
}

type line struct {
	Row    string   `json:"row"`
	Rules  []string `json:"rules"`
	Result string   `json:"result"`
	Reason string   `json:"reason,omitempty"`
}

// readJSON decodes a file into a value and answers its bytes.
func readJSON(file string, into any) []byte {
	raw, err := os.ReadFile(file)
	if err != nil {
		fail(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		fail(fmt.Errorf("%s: %w", file, err))
	}
	return raw
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "rows:", err)
	os.Exit(2)
}

// row is one line of a corpus file: its value, and the line as written.
type row struct {
	value map[string]any
	text  json.RawMessage
}

// given is the row's `given` as the file writes it. encoding/json keeps no
// order of keys, and an implementation may write a value it is given with
// its keys as they were (a `json:` ref), so a testee is sent these bytes.
func (r row) given() json.RawMessage {
	var parts struct{ Given json.RawMessage }
	_ = json.Unmarshal(r.text, &parts)
	return parts.Given
}

func rowsOf(file string) []row {
	f, err := os.Open(file)
	if err != nil {
		fail(err)
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1<<20), 1<<26)
	var rows []row
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) == "" {
			continue
		}
		one := row{text: append(json.RawMessage(nil), scanner.Bytes()...)}
		if err := json.Unmarshal(one.text, &one.value); err != nil {
			fail(fmt.Errorf("%s: %w", file, err))
		}
		rows = append(rows, one)
	}
	return rows
}

func stringsOf(v any) []string {
	out := []string{}
	list, _ := v.([]any)
	for _, one := range list {
		out = append(out, fmt.Sprint(one))
	}
	return out
}

// answer asks the Go subject or the testee for a row's answer; ok is false
// when neither implements the subject.
func answer(t *testee, preferBuiltin bool, subject string, given json.RawMessage) (got any, skip string) {
	if fn, ok := builtins[subject]; ok && (preferBuiltin || t == nil) {
		var g map[string]any
		_ = json.Unmarshal(given, &g)
		value, err := fn(g)
		if err != nil {
			return map[string]any{"thrown": err.Error()}, ""
		}
		return roundTrip(value), ""
	}
	if t == nil {
		return nil, "no subject " + subject
	}
	r, err := t.ask(map[string]any{"op": "call", "subject": subject, "given": given})
	if err != nil {
		fail(err)
	}
	if r.Unsupported != nil {
		return nil, *r.Unsupported
	}
	if r.Refused != nil {
		var refused any
		_ = json.Unmarshal(r.Refused, &refused)
		return map[string]any{"refused": refused}, ""
	}
	var value any
	if r.Answer != nil {
		_ = json.Unmarshal(r.Answer, &value)
	}
	return value, ""
}

// roundTrip gives a Go value the shape JSON decoding would.
func roundTrip(v any) any {
	raw, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(raw, &out)
	return out
}

func main() {
	corpus := flag.String("corpus", "../packages/protocol/src/conformance", "the conformance directory")
	command := flag.String("testee", "", "a testee process to run the rows against")
	preferBuiltin := flag.Bool("builtin", false, "answer with the Go subjects where there is one")
	flag.Parse()

	var m manifest
	readJSON(path.Join(*corpus, "manifest.json"), &m)
	v := newValidator(*corpus)
	var whole any
	readJSON(path.Join(*corpus, "manifest.json"), &whole)
	if errs := v.check("schemas/manifest.schema.json", whole); len(errs) > 0 {
		fail(fmt.Errorf("manifest.json breaks its schema: %v", errs))
	}
	if m.Format != 1 || m.Operators != 1 {
		fail(fmt.Errorf("corpus format %d, operators %d: this runner reads 1 and 1", m.Format, m.Operators))
	}
	var t *testee
	implementation, attachment := "go-builtin", "in-process"
	if *command != "" {
		started, err := startTestee(*command)
		if err != nil {
			fail(err)
		}
		t, implementation, attachment = started, *command, "stdio"
		defer t.close()
	}
	typeOf := func(name string, value any) bool {
		return len(v.check("../../schema/protocol.schema.json#/$defs/"+name, value)) == 0
	}
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	emit := func(value any) {
		raw, _ := json.Marshal(value)
		out.Write(append(raw, '\n'))
	}
	emit(map[string]any{"report": 1, "corpus": map[string]any{"format": m.Format, "protocol": m.Protocol}, "implementation": implementation, "attachment": attachment})
	var lines []line
	for _, file := range m.Files {
		if file.Family != "pure" && file.Family != "adapter" {
			continue
		}
		for _, one := range rowsOf(path.Join(*corpus, file.Path)) {
			row := one.value
			l := line{Row: strings.TrimSuffix(file.Path, ".jsonl") + "/" + fmt.Sprint(row["id"]), Rules: stringsOf(row["rules"])}
			var broken []string
			for _, schema := range file.Schemas {
				broken = append(broken, v.check(schema, row)...)
			}
			got, skip := any(nil), ""
			if len(broken) == 0 {
				got, skip = answer(t, *preferBuiltin, file.Subject, one.given())
			}
			switch {
			case len(broken) > 0:
				l.Result, l.Reason = "fail", "the row breaks its schema: "+strings.Join(broken, "; ")
			case skip != "":
				l.Result, l.Reason = "skipped", skip
			default:
				mt := &matcher{exact: file.Matching != "subset", bindings: map[string]any{}, typeOf: typeOf}
				if miss := mt.match(row["answer"], got, ""); miss != "" {
					l.Result, l.Reason = "fail", miss
				} else {
					l.Result = "pass"
				}
			}
			lines = append(lines, l)
			emit(l)
		}
	}
	lines = append(lines, replayLines(*corpus, m, t, *preferBuiltin, typeOf, emit)...)
	lines = append(lines, scenarioLines(*corpus, m, v, typeOf, emit)...)
	summary, failed := summarize(lines)
	emit(map[string]any{"summary": summary})
	if failed {
		out.Flush()
		os.Exit(1)
	}
}

// summarize counts rows by result and judges each cited rule: fail if a row
// citing it failed, pass if one passed and none failed, unproven if every
// row citing it was skipped.
func summarize(lines []line) (map[string]any, bool) {
	rows := map[string]int{"pass": 0, "fail": 0, "skipped": 0}
	verdict := map[string]string{}
	var order []string
	for _, l := range lines {
		rows[l.Result]++
		for _, cite := range l.Rules {
			id, _, _ := strings.Cut(cite, "#")
			held, seen := verdict[id]
			if !seen {
				order = append(order, id)
				held = "unproven"
			}
			if held != "fail" && l.Result == "fail" {
				held = "fail"
			} else if held != "fail" && l.Result == "pass" {
				held = "pass"
			}
			verdict[id] = held
		}
	}
	rules := map[string]int{"pass": 0, "fail": 0, "unproven": 0}
	unproven := []string{}
	for _, id := range order {
		rules[verdict[id]]++
		if verdict[id] == "unproven" {
			unproven = append(unproven, id)
		}
	}
	return map[string]any{"rows": rows, "rules": rules, "unproven": unproven}, rows["fail"] > 0
}
