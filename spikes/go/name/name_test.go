package name_test

import (
	"encoding/json"
	"testing"

	"intx/internal/fixture"
	"intx/name"
)

func answer(r *name.Refusal) json.RawMessage {
	if r != nil {
		return fixture.Refused(string(r.Reason))
	}
	return fixture.Accepted
}

func TestEveryNameVector(t *testing.T) {
	for _, file := range []string{"names/valid.jsonl", "names/refused.jsonl"} {
		t.Run(file, func(t *testing.T) {
			fixture.RunVectors(t, file, func(raw json.RawMessage) (json.RawMessage, error) {
				var given struct{ Grammar, Value string }
				if err := json.Unmarshal(raw, &given); err != nil {
					return nil, err
				}
				switch given.Grammar {
				case "name":
					return answer(name.NameRefusal(given.Value)), nil
				case "pattern":
					return answer(name.PatternRefusal(given.Value)), nil
				}
				return answer(name.WordPatternRefusal(given.Value)), nil
			})
		})
	}
}

func TestEveryWordVector(t *testing.T) {
	fixture.RunVectors(t, "names/words.jsonl", func(raw json.RawMessage) (json.RawMessage, error) {
		var given string
		if err := json.Unmarshal(raw, &given); err != nil {
			return nil, err
		}
		w, r := name.ParseWord(given)
		if r != nil {
			return answer(r), nil
		}
		return json.Marshal(w)
	})
}

func TestEveryMatchVector(t *testing.T) {
	fixture.RunVectors(t, "names/matches.jsonl", func(raw json.RawMessage) (json.RawMessage, error) {
		var given struct{ Grammar, Pattern, Value string }
		if err := json.Unmarshal(raw, &given); err != nil {
			return nil, err
		}
		got := name.MatchWord(given.Pattern, given.Value)
		if given.Grammar == "name" {
			got = name.MatchName(given.Pattern, given.Value)
		}
		return json.Marshal(got)
	})
}

// The message says the rule in a sentence a configuration error shows as it
// stands.
func TestARefusalSaysItsRule(t *testing.T) {
	const want = `"coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*)`
	if got := name.PatternRefusal("coder*").Message; got != want {
		t.Fatalf("got %q", got)
	}
}

// The published schema's Name, which the codec checks a directorRef and a
// pool against, agrees with IsName on every name vector.
func TestTheSchemaAgreesOnNames(t *testing.T) {
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"names/valid.jsonl", "names/refused.jsonl"} {
		rows, err := fixture.Vectors(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			var given struct{ Grammar, Value string }
			if err := json.Unmarshal(row.Given, &given); err != nil {
				t.Fatal(err)
			}
			if given.Grammar != "name" {
				continue
			}
			raw, _ := json.Marshal(given.Value)
			if schemaTakes := c.CheckValue("Name", raw) == nil; schemaTakes != name.IsName(given.Value) {
				t.Errorf("%s: the schema takes it %v, IsName %v", row.Name, schemaTakes, name.IsName(given.Value))
			}
		}
	}
}
