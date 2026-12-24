// Command testee answers the protocol's language-neutral rows on stdin and
// stdout, one JSON value a line, as the contract in the protocol's
// scripts/rows.ts has it. Its argument is what it answers: rows, executor
// or conversations.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"intx/internal/fixture"
	"intx/internal/rows"
	"intx/internal/scenario"
	"intx/internal/talk"
)

const implementation = "corbits-go"

// lines writes answers, each whole, from any goroutine.
type lines struct {
	mu  sync.Mutex
	out *bufio.Writer
}

func (l *lines) write(answer map[string]any) {
	raw, err := json.Marshal(answer)
	if err != nil {
		raw, _ = json.Marshal(map[string]any{"id": answer["id"], "error": err.Error()})
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.out.Write(append(raw, '\n'))
	_ = l.out.Flush()
}

// request is one line asked, of any mode.
type request struct {
	ID      any             `json:"id"`
	Op      string          `json:"op"`
	Subject string          `json:"subject"`
	Given   json.RawMessage `json:"given"`
}

func main() {
	mode := ""
	if len(os.Args) == 2 {
		mode = os.Args[1]
	}
	codec, err := fixture.Codec()
	if err != nil {
		fail(err)
	}
	out := &lines{out: bufio.NewWriter(os.Stdout)}
	switch mode {
	case "rows":
		r, err := rows.New()
		if err != nil {
			fail(err)
		}
		d := durables{codec}
		take(answering(out, append(r.Subjects(), durableSubjects...), func(subject string, given json.RawMessage) (any, bool, error) {
			if answer, ok, err := d.answer(subject, given); ok {
				return answer, ok, err
			}
			return r.Answer(subject, given)
		}))
	case "conversations":
		t := &talk.Testee{Implementation: implementation, Codec: codec, Write: out.write}
		take(func(line []byte) {
			var req talk.Request
			if err := json.Unmarshal(line, &req); err != nil {
				out.write(map[string]any{"id": req.ID, "error": err.Error()})
				return
			}
			t.Take(req)
		})
	case "executor":
		const subject = "executor.scenario"
		scenario.Serve(codec, func(play func(json.RawMessage) (*scenario.Seen, error)) {
			take(answering(out, []string{subject}, func(asked string, given json.RawMessage) (any, bool, error) {
				if asked != subject {
					return nil, false, nil
				}
				seen, err := play(given)
				return seen, true, err
			}))
		})
	default:
		fmt.Fprintln(os.Stderr, "usage: testee rows|executor|conversations")
		os.Exit(2)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}

// take hands each line of stdin to f until it closes.
func take(f func([]byte)) {
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	for {
		line, err := in.ReadBytes('\n')
		if len(line) > 1 {
			f(line)
		}
		if err != nil {
			return
		}
	}
}

// answering answers calls of subjects one at a time, in the order asked.
func answering(out *lines, subjects []string, answer func(string, json.RawMessage) (any, bool, error)) func([]byte) {
	return func(line []byte) {
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			out.write(map[string]any{"error": err.Error()})
			return
		}
		if req.Op == "hello" {
			out.write(map[string]any{"id": req.ID, "ok": map[string]any{"format": 1, "implementation": implementation, "subjects": subjects}})
			return
		}
		answer, ok, err := answer(req.Subject, req.Given)
		switch {
		case !ok:
			out.write(map[string]any{"id": req.ID, "unsupported": "this implementation has no " + req.Subject})
		case err != nil:
			out.write(map[string]any{"id": req.ID, "answer": map[string]string{"thrown": err.Error()}})
		default:
			out.write(map[string]any{"id": req.ID, "answer": answer})
		}
	}
}
