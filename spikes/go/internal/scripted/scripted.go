// Package scripted holds driven ports that answer from a script, for
// tests and the logs the TypeScript reference checks.
package scripted

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"

	"intx/event"
	"intx/port"
)

// Inference answers each call with the next of Replies, and hangs a call
// past the last until it is aborted.
type Inference struct {
	Replies []port.InferenceOutput

	mu     sync.Mutex
	calls  int
	called chan struct{}
}

// Called is closed once the first call is made.
func (in *Inference) Called() <-chan struct{} {
	in.mu.Lock()
	defer in.mu.Unlock()
	return in.calledLocked()
}

func (in *Inference) calledLocked() chan struct{} {
	if in.called == nil {
		in.called = make(chan struct{})
	}
	return in.called
}

// Call answers inference.complete.
func (in *Inference) Call(ctx context.Context, op string, _ json.RawMessage, _ port.Context) (json.RawMessage, error) {
	if op != "complete" {
		return nil, fmt.Errorf("inference has no op %s", op)
	}
	in.mu.Lock()
	i := in.calls
	in.calls++
	if i == 0 {
		close(in.calledLocked())
	}
	in.mu.Unlock()
	if i < len(in.Replies) && ctx.Err() == nil {
		return json.Marshal(in.Replies[i])
	}
	<-ctx.Done()
	return nil, port.Aborted()
}

// Reply is an assistant turn of text, and tool calls after it.
func Reply(at, text string, calls ...event.ToolCall) port.InferenceOutput {
	model := "scripted"
	content := []event.Block{event.TextBlock(text)}
	for _, c := range calls {
		b, _ := json.Marshal(struct {
			Type string `json:"type"`
			event.ToolCall
		}{"tool_call", c})
		content = append(content, b)
	}
	stop := "end"
	if len(calls) > 0 {
		stop = "tool-use"
	}
	return port.InferenceOutput{
		Turn:       event.Turn{Role: "assistant", Content: content, Model: &model, At: at},
		Usage:      event.TokenUsage{Input: 100, Output: 20},
		StopReason: stop,
	}
}

// Tools answers every call with Text and lists Definitions.
type Tools struct {
	Text        string
	Definitions []event.ToolDefinition
}

// Call answers tools.run and tools.list.
func (t Tools) Call(ctx context.Context, op string, input json.RawMessage, _ port.Context) (json.RawMessage, error) {
	if ctx.Err() != nil {
		return nil, port.Aborted()
	}
	switch op {
	case "run":
		var in port.ToolsRunInput
		if err := json.Unmarshal(input, &in); err != nil {
			return nil, err
		}
		content, _ := json.Marshal(t.Text)
		return json.Marshal(port.ToolsRunOutput{Result: port.ToolResult{CallID: in.Call.ID, Content: content}})
	case "list":
		return json.Marshal(port.ToolsListOutput{Tools: t.Definitions})
	}
	return nil, fmt.Errorf("tools has no op %s", op)
}
