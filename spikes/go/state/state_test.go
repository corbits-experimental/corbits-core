package state_test

import (
	"encoding/json"
	"strings"
	"testing"

	"intx/event"
	"intx/internal/fixture"
	"intx/schema"
	"intx/state"
)

func golden(t *testing.T, name string) []event.Event {
	t.Helper()
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	events, err := fixture.Golden(c, name)
	if err != nil {
		t.Fatal(err)
	}
	return events
}

func TestGoldenLogsFoldToTheirStatesAfterEveryEvent(t *testing.T) {
	names, err := fixture.GoldenNames()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			events := golden(t, name)
			states, err := fixture.States(name)
			if err != nil {
				t.Fatal(err)
			}
			if len(states) != len(events) {
				t.Fatalf("%d events and %d states", len(events), len(states))
			}
			s := state.New()
			for i, e := range events {
				s.Apply(e)
				got, err := json.Marshal(s)
				if err != nil {
					t.Fatal(err)
				}
				if want := states[i]; want.Seq != e.Seq || !schema.EqualJSON(got, want.State) {
					t.Fatalf("after seq %d %s\n got: %s\nwant: %s", e.Seq, e.Kind, got, want.State)
				}
			}
		})
	}
}

func TestFoldLeavesItsStartingStateUnchanged(t *testing.T) {
	events := golden(t, "isolated-tool-call")
	half := state.Fold(nil, events[:10])
	before, _ := json.Marshal(half)
	state.Fold(half, events[10:])
	after, _ := json.Marshal(half)
	if string(before) != string(after) {
		t.Fatal("Fold changed the state it was given")
	}
}

func TestFoldContinuesAsOneFold(t *testing.T) {
	events := golden(t, "workflow-race")
	whole, _ := json.Marshal(state.Fold(nil, events))
	parts, _ := json.Marshal(state.Fold(state.Fold(nil, events[:6]), events[6:]))
	if string(whole) != string(parts) {
		t.Fatal("folding in two parts differs from folding at once")
	}
}

// A run's pool and each child's are where they run, read into the status
// and children views.
func TestPoolsReachTheViews(t *testing.T) {
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	lines := []string{
		`{"v":1,"runId":"r","seq":1,"id":"e1","at":"2026-11-24T10:00:00.000Z","actor":{"executorId":"hub","lease":1},"kind":"run.started","data":{"directorRef":"triage","trigger":{"type":"manual","payload":{}},"pool":"lab"}}`,
		`{"v":1,"runId":"r","seq":2,"id":"e2","at":"2026-11-24T10:00:00.000Z","causationId":"e1","actor":{"executorId":"main","lease":2},"kind":"director.resolved","data":{"directorRef":"triage","directorHash":"h"}}`,
		`{"v":1,"runId":"r","seq":3,"id":"e3","at":"2026-11-24T10:00:00.000Z","causationId":"e2","actor":{"executorId":"main","lease":2},"kind":"child.spawned","data":{"childRunId":"c","directorRef":"reviewer","input":{"ref":"text:x"},"pool":"gpu"}}`,
	}
	s := state.New()
	for _, line := range lines {
		e, err := c.ParseEvent([]byte(line))
		if err != nil {
			t.Fatal(err)
		}
		s.Apply(e)
	}
	if s.Status.Pool != "lab" || s.Children["c"].Pool != "gpu" {
		t.Fatalf("pools: run %q, child %q", s.Status.Pool, s.Children["c"].Pool)
	}
	if _, err := c.ParseEvent([]byte(strings.Replace(lines[0], `"pool":"lab"`, `"pool":"Lab"`, 1))); err == nil {
		t.Fatal("a pool that is no name parsed")
	}
}
