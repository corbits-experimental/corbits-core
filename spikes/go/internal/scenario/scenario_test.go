package scenario_test

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/synctest"

	"intx/internal/fixture"
	"intx/internal/scenario"
)

// TestScenarios plays every executor scenario the conformance folder holds,
// read at run time, and compares the log, results, releases and queue it
// left. The protocol's own runner, over cmd/testee, compares the rest.
func TestScenarios(t *testing.T) {
	codec, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	ids, err := fixture.ScenarioNames()
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) == 0 {
		t.Fatal("no scenarios found")
	}
	for _, id := range ids {
		t.Run(id, func(t *testing.T) {
			t.Parallel()
			raw, err := fixture.Scenario(id)
			if err != nil {
				t.Fatal(err)
			}
			var expected scenario.Expected
			if err := json.Unmarshal(raw, &expected); err != nil {
				t.Fatal(err)
			}
			synctest.Test(t, func(t *testing.T) {
				seen, err := scenario.Play(t.Context(), raw, codec)
				if err != nil {
					t.Fatal(err)
				}
				if misses := expected.Misses(seen); len(misses) > 0 {
					t.Fatalf("%s:\n  %s", expected.Rule, strings.Join(misses, "\n  "))
				}
			})
		})
	}
}
