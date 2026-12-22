// Package fixture reads the protocol's language-neutral fixtures in place,
// in the repository this spike sits in.
package fixture

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"intx/event"
	"intx/schema"
)

const protocolDir = "packages/protocol"

// root walks up from the working directory to the repository root.
func root() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, protocolDir, "schema")); err == nil {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("no packages/protocol above the working directory")
		}
		dir = parent
	}
}

func protocolPath(parts ...string) (string, error) {
	r, err := root()
	return filepath.Join(append([]string{r, protocolDir}, parts...)...), err
}

// Codec checks against the published JSON Schema.
func Codec() (*event.Codec, error) {
	p, err := protocolPath("schema", "protocol.schema.json")
	if err != nil {
		return nil, err
	}
	s, err := schema.Load(p)
	if err != nil {
		return nil, err
	}
	return event.NewCodec(s), nil
}

// lines reads a JSON Lines file under conformance/, one value per line.
func lines(name string) ([]json.RawMessage, error) {
	p, err := protocolPath("src", "conformance", name)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	var out []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(make([]byte, 0, 1<<20), 1<<24)
	for sc.Scan() {
		if line := bytes.TrimSpace(sc.Bytes()); len(line) > 0 {
			out = append(out, bytes.Clone(line))
		}
	}
	return out, sc.Err()
}

// decodeLines reads a JSON Lines file of cases into T, one per line.
func decodeLines[T any](name string) ([]T, error) {
	raws, err := lines(name)
	if err != nil {
		return nil, err
	}
	out := make([]T, len(raws))
	for i, raw := range raws {
		if err := json.Unmarshal(raw, &out[i]); err != nil {
			return nil, fmt.Errorf("%s line %d: %w", name, i+1, err)
		}
	}
	return out, nil
}

// GoldenNames lists the golden logs by name, sorted.
func GoldenNames() ([]string, error) { return names("golden", ".jsonl") }

// ScenarioNames lists the executor scenarios by id, sorted.
func ScenarioNames() ([]string, error) { return names("scenarios", ".json") }

// Scenario reads the executor scenario of an id, as written.
func Scenario(id string) ([]byte, error) {
	p, err := protocolPath("src", "conformance", "scenarios", id+".json")
	if err != nil {
		return nil, err
	}
	return os.ReadFile(p)
}

// names lists the files of a folder under conformance/ with an extension,
// by name without it, sorted.
func names(folder, ext string) ([]string, error) {
	dir, err := protocolPath("src", "conformance", folder)
	if err != nil {
		return nil, err
	}
	paths, err := filepath.Glob(filepath.Join(dir, "*"+ext))
	if err != nil {
		return nil, err
	}
	out := make([]string, len(paths))
	for i, p := range paths {
		out[i] = strings.TrimSuffix(filepath.Base(p), ext)
	}
	slices.Sort(out)
	return out, nil
}

// GoldenLines reads a golden log, one raw event per line.
func GoldenLines(name string) ([]json.RawMessage, error) { return lines("golden/" + name + ".jsonl") }

// Golden reads a golden log and parses each event with c.
func Golden(c *event.Codec, name string) ([]event.Event, error) {
	raws, err := GoldenLines(name)
	if err != nil {
		return nil, err
	}
	return ParseAll(c, raws)
}

// ParseAll parses each of raws as a stored event.
func ParseAll(c *event.Codec, raws []json.RawMessage) ([]event.Event, error) {
	events := make([]event.Event, len(raws))
	for i, raw := range raws {
		e, err := c.ParseEvent(raw)
		if err != nil {
			return nil, fmt.Errorf("event %d: %w", i+1, err)
		}
		events[i] = e
	}
	return events, nil
}

// State is a line of states/<log>.jsonl: the state after the event at Seq.
type State struct {
	Seq   int64           `json:"seq"`
	State json.RawMessage `json:"state"`
}

// States reads the state after each event of a golden log.
func States(name string) ([]State, error) { return decodeLines[State]("states/" + name + ".jsonl") }

// Vector is a line of a pure-function vector file: what the
// function is given, and what it answers, or {"refused":{"code":...}}.
type Vector struct {
	Name   string          `json:"name"`
	Rules  []string        `json:"rules"`
	Given  json.RawMessage `json:"given"`
	Answer json.RawMessage `json:"answer"`
}

// Vectors reads a vector file by its path under the conformance directory.
func Vectors(file string) ([]Vector, error) { return decodeLines[Vector](file) }

// Refused is the answer of a row refused with code.
func Refused(code string) json.RawMessage {
	b, _ := json.Marshal(map[string]map[string]string{"refused": {"code": code}})
	return b
}

// Accepted is the answer of a row a function takes.
var Accepted = json.RawMessage(`"accepted"`)

// Answer is what a judge answers a row's given: a JSON value, or an error
// when it cannot judge it at all.
type Answer = func(given json.RawMessage) (json.RawMessage, error)

// RunVectors runs each row of file as a subtest that judges its given and
// fails unless the answer is the row's: the one runner of every vector file.
func RunVectors(t *testing.T, file string, judge Answer) {
	t.Helper()
	rows, err := Vectors(file)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		t.Run(row.Name, func(t *testing.T) {
			got, err := judge(row.Given)
			if err != nil {
				t.Fatal(err)
			}
			if !schema.EqualJSON(got, row.Answer) {
				t.Fatalf("answered %s, the row says %s", got, row.Answer)
			}
		})
	}
}

// TransitionGiven is what a transition row gives: the first Length events
// of golden log Log, then Events, every one accepted but the last, which is
// judged.
type TransitionGiven struct {
	Log    string            `json:"log"`
	Length int               `json:"length"`
	Events []json.RawMessage `json:"events"`
}

// Parse parses the row's whole log: the golden prefix, then its own events.
func (g TransitionGiven) Parse(c *event.Codec) ([]event.Event, error) {
	var prefix []json.RawMessage
	if g.Log != "" {
		golden, err := GoldenLines(g.Log)
		if err != nil {
			return nil, err
		}
		prefix = golden[:g.Length]
	}
	return ParseAll(c, slices.Concat(prefix, g.Events))
}
