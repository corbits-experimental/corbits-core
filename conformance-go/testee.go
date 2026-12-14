package main

// A testee process in any language, spoken to over stdin and stdout one
// JSON line each way (packages/protocol/scripts/rows-testee.ts is the
// reference's): {"id","op":"call","subject","given"} answered by
// {"id","answer"} | {"id","refused":{"code"}} | {"id","unsupported"}.

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"os/exec"
)

type reply struct {
	ID          int             `json:"id"`
	Answer      json.RawMessage `json:"answer"`
	Refused     json.RawMessage `json:"refused"`
	Unsupported *string         `json:"unsupported"`
	OK          json.RawMessage `json:"ok"`
}

type testee struct {
	cmd  *exec.Cmd
	in   io.WriteCloser
	out  *bufio.Scanner
	next int
}

func startTestee(command string) (*testee, error) {
	cmd := exec.Command("sh", "-c", command)
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 1<<20), 1<<26)
	return &testee{cmd: cmd, in: in, out: scanner}, nil
}

// ask sends one request and reads its answer; the runner asks one at a time.
func (t *testee) ask(request map[string]any) (reply, error) {
	t.next++
	request["id"] = t.next
	line, _ := json.Marshal(request)
	if _, err := t.in.Write(append(line, '\n')); err != nil {
		return reply{}, err
	}
	if !t.out.Scan() {
		return reply{}, io.ErrUnexpectedEOF
	}
	var r reply
	err := json.Unmarshal(t.out.Bytes(), &r)
	return r, err
}

func (t *testee) close() {
	_ = t.in.Close()
	_ = t.cmd.Wait()
}
