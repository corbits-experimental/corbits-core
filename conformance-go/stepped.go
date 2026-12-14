package main

// The stepped pass: every row of every manifest file whose family is
// `stepped`, one at a time, on a testee over the stdio contract for
// conversations, one report line each, as stepped/corpus.ts's
// runConversations has them, then the summary. Exit 1 on a failing row.
//
// With --hub, the rows of port hub are played by this runner itself over
// HTTP (hub.go), the hub made and driven through that control channel.
//
// Usage: go run . --corpus <conformance dir> --stepped "<testee command>" [--hub "<control command>"]

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path"
	"slices"
	"strings"
)

// The pass is its own entry, taken before main reads main's flags, so the
// pure rows' runner is left as it is.
func init() {
	if !slices.ContainsFunc(os.Args[1:], func(arg string) bool {
		return arg == "-stepped" || arg == "--stepped" || strings.HasPrefix(arg, "-stepped=") || strings.HasPrefix(arg, "--stepped=")
	}) {
		return
	}
	flags := flag.NewFlagSet("stepped", flag.ExitOnError)
	corpus := flags.String("corpus", "../packages/protocol/src/conformance", "the conformance directory")
	command := flags.String("stepped", "", "a conversation testee to play the stepped rows on")
	hub := flags.String("hub", "", "a hub's control channel, to play the rows of port hub over HTTP")
	_ = flags.Parse(os.Args[1:])
	os.Exit(runStepped(*corpus, *command, *hub))
}

// steppedRows reads a JSON Lines file with each row's keys in order.
func steppedRows(file string) []*object {
	raw, err := os.ReadFile(file)
	if err != nil {
		fail(err)
	}
	var rows []*object
	for _, one := range bytes.Split(raw, []byte("\n")) {
		if len(bytes.TrimSpace(one)) == 0 {
			continue
		}
		value, err := parseJS(one)
		row, isObject := value.(*object)
		if err != nil || !isObject {
			fail(fmt.Errorf("%s: a row that is no object: %v", file, err))
		}
		rows = append(rows, row)
	}
	return rows
}

func runStepped(corpus, command, control string) int {
	var m manifest
	readJSON(path.Join(corpus, "manifest.json"), &m)
	v := newValidator(corpus)
	t, err := startWire(command)
	if err != nil {
		fail(err)
	}
	defer t.end()
	hello, err := t.ask("hello")
	if err != nil {
		fail(err)
	}
	said, _ := hello.(*object)
	if said == nil {
		said = newObject()
	}
	ports, offers := stringsOf(plain(said.at("ports"))), stringsOf(plain(said.at("offers")))
	played := stepTestee(t)
	if control != "" {
		h, err := startHub(control)
		if err != nil {
			fail(err)
		}
		defer h.control.close()
		played = &routed{wire: t, hub: newHubWire(h)}
		if !slices.Contains(ports, "hub") {
			ports = append(ports, "hub")
		}
	}
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	var lines []line
	for _, file := range m.Files {
		if file.Family != "stepped" {
			continue
		}
		for _, row := range steppedRows(path.Join(corpus, file.Path)) {
			l, shown := steppedLine(played, v, file, row, ports, offers)
			lines = append(lines, l)
			fmt.Fprintln(out, shown)
		}
	}
	summary, failed := summarize(lines)
	raw, _ := json.Marshal(map[string]any{"summary": summary})
	fmt.Fprintln(out, string(raw))
	if failed {
		return 1
	}
	return 0
}

// steppedLine plays one row and answers its report line, both as the
// summary counts it and as it is printed.
func steppedLine(t stepTestee, v *validator, file manifestFile, row *object, ports, offers []string) (line, string) {
	l := line{Row: file.Path + "/" + jsString(row.at("id")), Rules: stringsOf(plain(row.at("rules")))}
	var broken []string
	for _, schema := range file.Schemas {
		broken = append(broken, v.check(schema, plain(row))...)
	}
	port := jsString(row.at("port"))
	switch {
	case len(broken) > 0:
		l.Result, l.Reason = "fail", "breaks its schema: "+strings.Join(broken, "; ")
	case !slices.Contains(ports, port):
		l.Result, l.Reason = "skipped", "the testee serves no "+port+" port"
	default:
		report := runRow(t, row, offers, defTypeOf(v))
		l.Result, l.Reason = report.result, reasonOf(report)
	}
	shown := obj("row", l.Row, "rules", row.at("rules"), "result", l.Result)
	if l.Reason != "" {
		shown.set("reason", l.Reason)
	}
	return l, text(shown)
}

// reasonOf is a report's reason: the step that failed and why, or the
// capabilities the testee lacks.
func reasonOf(r rowReport) string {
	if r.message == "" && len(r.missing) == 0 {
		return ""
	}
	why := r.message
	if why == "" {
		parts := make([]string, len(r.missing))
		for i, one := range r.missing {
			parts[i] = "requires " + one
		}
		why = strings.Join(parts, ", ")
	}
	if r.step >= 0 {
		return fmt.Sprintf("step %d: %s", r.step, why)
	}
	return why
}
