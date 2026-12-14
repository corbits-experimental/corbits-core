package event_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"intx/event"
	"intx/internal/fixture"
	"intx/schema"
)

func codec(t *testing.T) *event.Codec {
	t.Helper()
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestGoldenLogsParseAndRoundTrip(t *testing.T) {
	c := codec(t)
	names, err := fixture.GoldenNames()
	if err != nil {
		t.Fatal(err)
	}
	if len(names) == 0 {
		t.Fatal("no golden logs found")
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			lines, err := fixture.GoldenLines(name)
			if err != nil {
				t.Fatal(err)
			}
			for _, line := range lines {
				e, err := c.ParseEvent(line)
				if err != nil {
					t.Fatalf("%s: %v", line, err)
				}
				out, err := json.Marshal(e)
				if err != nil {
					t.Fatal(err)
				}
				if !schema.EqualJSON(line, out) {
					t.Fatalf("seq %d does not round-trip:\n in: %s\nout: %s", e.Seq, line, out)
				}
			}
		})
	}
}

// refusal names a parse error as parse/refused.jsonl does.
func refusal(err error) string {
	var (
		unsupported *event.UnsupportedFormat
		unknown     *event.UnknownKind
		invalid     *event.Invalid
	)
	switch {
	case errors.As(err, &unsupported):
		return "unsupported-format"
	case errors.As(err, &unknown):
		return "unknown-kind"
	case errors.As(err, &invalid):
		return "shape"
	}
	return "none"
}

func TestParseVectors(t *testing.T) {
	c := codec(t)
	for _, file := range []string{"parse/valid.jsonl", "parse/refused.jsonl"} {
		t.Run(file, func(t *testing.T) {
			fixture.RunVectors(t, file, func(given json.RawMessage) (json.RawMessage, error) {
				if _, err := c.ParseEvent(given); err != nil {
					return fixture.Refused(refusal(err)), nil
				}
				return fixture.Accepted, nil
			})
		})
	}
}

const started = `{"v":1,"runId":"r","seq":1,"id":"e1","at":"2026-11-24T10:00:00.000Z","actor":{"executorId":"x","lease":1},"kind":"run.started","data":{"directorRef":"d","trigger":{"type":"manual","payload":{}}}}`

func TestARefusalNamesTheField(t *testing.T) {
	c := codec(t)
	cases := []struct {
		name, raw, issue string
	}{
		{"an unknown key in data", strings.Replace(started, `"directorRef":"d"`, `"directorRef":"d","customer":1`, 1), "data.customer must be removed"},
		{"an unknown envelope key", strings.Replace(started, `"v":1`, `"v":1,"extra":true`, 1), "extra must be removed"},
		{"a missing key", strings.Replace(started, `"directorRef":"d",`, ``, 1), "data.directorRef must be present"},
		{"a malformed id", strings.Replace(started, `"id":"e1"`, `"id":"e 1"`, 1), "id must match"},
		{"a time not in IsoTime", strings.Replace(started, `.000Z`, `+00:00`, 1), "at must match"},
		{"an empty trigger type", strings.Replace(started, `"type":"manual"`, `"type":""`, 1), "data.trigger.type must be at least 1"},
		{"a principal too long", strings.Replace(started, `"directorRef":"d"`, `"directorRef":"d","principal":"`+strings.Repeat("é", 257)+`"`, 1), "data.principal must be at most 256"},
		{"seq zero", strings.Replace(started, `"seq":1`, `"seq":0`, 1), "seq must be at least 1"},
		{"seq past a double's integers", strings.Replace(started, `"seq":1`, `"seq":9007199254740993`, 1), "seq must be at most"},
		{"a number past a double's range", strings.Replace(started, `"payload":{}`, `"payload":{"n":1e400}`, 1), "beyond a double's range"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := c.ParseEvent([]byte(tc.raw))
			if !strings.Contains(err.Error(), tc.issue) {
				t.Fatalf("want an issue containing %q, got %q", tc.issue, err)
			}
		})
	}
}

// A number is read as the double nearest it and written as JSON.stringify
// writes that double (§2.1).
func TestNumbersAreDoubles(t *testing.T) {
	c := codec(t)
	cases := []struct{ written, read string }{
		{`9007199254740993`, `9007199254740992`},
		{`3.0`, `3`},
		{`1e21`, `1e+21`},
		{`0.0000001`, `1e-7`},
		{`-0`, `0`},
		{`0.1`, `0.1`},
	}
	for _, tc := range cases {
		e, err := c.ParseEvent([]byte(strings.Replace(started, `"payload":{}`, `"payload":{"n":`+tc.written+`}`, 1)))
		if err != nil {
			t.Fatalf("%s: %v", tc.written, err)
		}
		raw, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		if want := `"payload":{"n":` + tc.read + `}`; !strings.Contains(string(raw), want) {
			t.Errorf("%s: written back as %s, want %s", tc.written, raw, want)
		}
	}
}

func TestClassify(t *testing.T) {
	cases := []struct {
		kind string
		want event.KindOf
	}{
		{"run.started", event.KindOf{Known: true, Class: event.ClassDecision}},
		{"input.cancel", event.KindOf{Known: true, Class: event.ClassInput}},
		{"intent.tools.run", event.KindOf{Known: true, Class: event.ClassIntent, Port: "tools", Op: "run"}},
		{"outcome.tools.run", event.KindOf{Known: true, Class: event.ClassOutcome, Port: "tools", Op: "run"}},
		{"payments:charged", event.KindOf{Known: true, Class: event.ClassDecision, Module: "payments", Name: "charged"}},
		{"input.payments:paid", event.KindOf{Known: true, Class: event.ClassInput, Module: "payments", Name: "paid"}},
		{"intent.payments:charge", event.KindOf{Known: true, Class: event.ClassIntent, Module: "payments", Op: "charge"}},
		{"intent.tools.guess", event.KindOf{}},
		{"input:thing", event.KindOf{}},
	}
	for _, tc := range cases {
		if got := event.Classify(tc.kind); got != tc.want {
			t.Errorf("%s: got %+v, want %+v", tc.kind, got, tc.want)
		}
	}
}
