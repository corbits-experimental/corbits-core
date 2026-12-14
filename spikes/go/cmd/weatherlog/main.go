// Command weatherlog runs a scenario of the weather director on the memory
// adapters and writes its log as JSON lines, or with -states the state this
// implementation folds after each event, for the TypeScript reference to
// check.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"intx/internal/fixture"
	"intx/internal/weatherrun"
	"intx/state"
)

func main() {
	name := flag.String("scenario", "weather", "weather, recovery or cancel")
	states := flag.Bool("states", false, "write the state after each event instead of the log")
	flag.Parse()
	if err := run(*name, *states); err != nil {
		fmt.Fprintln(os.Stderr, "weatherlog:", err)
		os.Exit(1)
	}
}

func run(name string, states bool) error {
	codec, err := fixture.Codec()
	if err != nil {
		return err
	}
	ctx := context.Background()
	nd := weatherrun.NewNode(codec)
	runID := "run-" + name
	switch name {
	case "weather":
		_, err = weatherrun.Weather(ctx, nd, runID)
	case "recovery":
		_, _, err = weatherrun.Recovery(ctx, nd, runID)
	case "cancel":
		_, err = weatherrun.Cancel(ctx, nd, runID)
	default:
		err = fmt.Errorf("no scenario %q", name)
	}
	if err != nil {
		return err
	}
	events, err := nd.Events(ctx, runID)
	if err != nil {
		return err
	}
	out := json.NewEncoder(os.Stdout)
	s := state.New()
	for _, e := range events {
		var line any = e
		if states {
			s.Apply(e)
			line = s
		}
		if err := out.Encode(line); err != nil {
			return err
		}
	}
	return nil
}
