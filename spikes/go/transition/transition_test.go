package transition_test

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"intx/event"
	"intx/internal/fixture"
	"intx/state"
	"intx/transition"
)

func codec(t *testing.T) *event.Codec {
	t.Helper()
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// accept validates and folds each event, failing at the first refused.
func accept(t *testing.T, events []event.Event) *state.Run {
	t.Helper()
	s := state.New()
	for _, e := range events {
		if err := transition.Validate(s, e); err != nil {
			t.Fatalf("seq %d %s refused: %v", e.Seq, e.Kind, err)
		}
		s.Apply(e)
	}
	return s
}

func TestGoldenLogsAreLegalEventByEvent(t *testing.T) {
	c := codec(t)
	names, err := fixture.GoldenNames()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			events, err := fixture.Golden(c, name)
			if err != nil {
				t.Fatal(err)
			}
			accept(t, events)
		})
	}
}

func TestTransitionVectors(t *testing.T) {
	c := codec(t)
	for _, file := range []string{"transitions/refused.jsonl", "transitions/accepted.jsonl"} {
		t.Run(file, func(t *testing.T) {
			fixture.RunVectors(t, file, func(raw json.RawMessage) (json.RawMessage, error) {
				var given fixture.TransitionGiven
				if err := json.Unmarshal(raw, &given); err != nil {
					return nil, err
				}
				events, err := given.Parse(c)
				if err != nil {
					return nil, err
				}
				last := events[len(events)-1]
				state := accept(t, events[:len(events)-1])
				var refusal *transition.Refusal
				if err := transition.Validate(state, last); errors.As(err, &refusal) {
					return fixture.Refused(refusal.Rule.Code), nil
				} else if err != nil {
					return nil, err
				}
				return json.Marshal(accept(t, events))
			})
		})
	}
}

func TestRefusedTransitionsNameTheirRule(t *testing.T) {
	c := codec(t)
	rows, err := fixture.Vectors("transitions/refused.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		t.Run(row.Name, func(t *testing.T) {
			var given fixture.TransitionGiven
			if err := json.Unmarshal(row.Given, &given); err != nil {
				t.Fatal(err)
			}
			events, err := given.Parse(c)
			if err != nil {
				t.Fatal(err)
			}
			last := events[len(events)-1]
			err = transition.Validate(accept(t, events[:len(events)-1]), last)
			var refusal *transition.Refusal
			if !errors.As(err, &refusal) || !slices.Contains(row.Rules, "transition."+refusal.Rule.ID) {
				t.Fatalf("want a refusal by %s, got %v", row.Rules, err)
			}
		})
	}
}
