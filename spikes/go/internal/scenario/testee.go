package scenario

import (
	"encoding/json"
	"os"
	"testing"
	"testing/synctest"

	"intx/event"
)

// Serve runs serve with a function that plays a scenario, and does not
// return: a synctest bubble, which tells exactly when an executor rests,
// is only to be had inside a test, so the whole process becomes one.
func Serve(codec *event.Codec, serve func(play func(json.RawMessage) (*Seen, error))) {
	run := func(t *testing.T) {
		serve(func(raw json.RawMessage) (seen *Seen, err error) {
			synctest.Test(t, func(t *testing.T) { seen, err = Play(t.Context(), raw, codec) })
			return seen, err
		})
		os.Exit(0) // Before the test's own PASS reaches stdout.
	}
	all := func(string, string) (bool, error) { return true, nil }
	testing.Main(all, []testing.InternalTest{{Name: "testee", F: run}}, nil, nil)
}
