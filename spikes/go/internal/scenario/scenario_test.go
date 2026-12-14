package scenario_test

import (
	"strings"
	"testing"
	"testing/synctest"

	"intx/internal/fixture"
	"intx/internal/scenario"
)

// TestScenarios runs every executor scenario the conformance folder holds,
// read at run time; none is skipped.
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
			s, err := scenario.Load(id)
			if err != nil {
				t.Fatal(err)
			}
			synctest.Test(t, func(t *testing.T) {
				problems, err := scenario.Run(s, codec)
				if err != nil {
					t.Fatalf("%s: %v", s.Rule, err)
				}
				if len(problems) > 0 {
					t.Fatalf("%s:\n  %s", s.Rule, strings.Join(problems, "\n  "))
				}
			})
		})
	}
}
