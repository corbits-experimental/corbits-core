// Command fold reads a log as JSON lines on stdin, checks each event
// against the schema and the transition rules, and writes the state after
// each event as JSON lines.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"

	"intx/internal/fixture"
	"intx/state"
	"intx/transition"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "fold:", err)
		os.Exit(1)
	}
}

func run() error {
	codec, err := fixture.Codec()
	if err != nil {
		return err
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 0, 1<<20), 1<<20)
	out := json.NewEncoder(os.Stdout)
	s := state.New()
	for in.Scan() {
		e, err := codec.ParseEvent(in.Bytes())
		if err != nil {
			return err
		}
		if err := transition.Validate(s, e); err != nil {
			return fmt.Errorf("seq %d: %w", e.Seq, err)
		}
		s.Apply(e)
		if err := out.Encode(s); err != nil {
			return err
		}
	}
	return in.Err()
}
