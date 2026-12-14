// Package weather is a hand-written director: it asks a model, runs the
// tools the model calls, gives the model their results and completes with
// the model's reply.
package weather

import (
	"encoding/json"
	"fmt"

	"intx/event"
	"intx/executor"
	"intx/port"
	"intx/state"
)

// Tool is the one tool this agent offers.
var Tool = event.ToolDefinition{
	Name:        "weather",
	Description: "Current weather for a city",
	InputSchema: json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}`),
}

// Director is the weather agent.
type Director struct {
	Source event.InferenceSourceRef
}

func (Director) Ref() string  { return "weather" }
func (Director) Hash() string { return "sha256-go-weather-1" }

func (d Director) Decide(s *state.Run, cause executor.Cause) ([]executor.Command, error) {
	switch c := cause.(type) {
	case executor.Started:
		var payload struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(s.Status.Trigger.Payload, &payload); err != nil || payload.Text == "" {
			return []executor.Command{executor.Fail{Error: event.Failure{Code: "invalid-input", Message: "the trigger carries no text"}}}, nil
		}
		turn := event.Turn{Role: "user", Content: []event.Block{event.TextBlock(payload.Text)}, At: c.At}
		return []executor.Command{executor.Append{Decision: event.TurnAppendedData{Turn: turn}}, d.ask(s, 1)}, nil
	case executor.Outcome:
		return d.onOutcome(s, c)
	}
	return nil, nil
}

// ask issues inference over the conversation and extra entries this
// decision appends before it.
func (d Director) ask(s *state.Run, extra int) executor.Command {
	n := len(s.Conversation) + extra
	return executor.Issue{
		Port: "inference", Op: "complete", IntentID: fmt.Sprintf("inference-%d", len(s.IntentIDs)+1),
		Input: port.InferenceIssued{Source: d.Source, Conversation: &n, Tools: []event.ToolDefinition{Tool}},
	}
}

func (d Director) onOutcome(s *state.Run, c executor.Outcome) ([]executor.Command, error) {
	result := c.Event.Data.(event.OutcomeData).Result
	switch c.Intent.Kind {
	case event.IntentKind("inference", "complete"):
		if !result.OK {
			if result.Error.Code == "interrupted" {
				return []executor.Command{d.ask(s, 0)}, nil
			}
			return []executor.Command{executor.Fail{Error: *result.Error}}, nil
		}
		var out port.InferenceOutput
		if err := json.Unmarshal(result.Output, &out); err != nil {
			return nil, err
		}
		return d.onReply(s, out), nil
	case event.IntentKind("tools", "run"):
		return d.onToolResult(s, c, result)
	}
	return nil, nil
}

func (d Director) onReply(s *state.Run, out port.InferenceOutput) []executor.Command {
	source := d.Source
	if out.Served != nil {
		source = *out.Served
	}
	cmds := []executor.Command{
		executor.Append{Decision: event.TurnAppendedData{Turn: out.Turn}},
		executor.Append{Decision: event.UsageRecordedData{Usage: out.Usage, Source: source}},
	}
	calls := 0
	for _, b := range out.Turn.Content {
		if call, ok := b.ToolCall(); ok {
			calls++
			cmds = append(cmds, executor.Issue{
				Port: "tools", Op: "run", IntentID: "tool-" + call.ID,
				Input: port.ToolsRunInput{Call: call, Grants: []json.RawMessage{}},
			})
		}
	}
	if calls == 0 {
		cmds = append(cmds, executor.Complete{Output: new(event.TextRef(event.TextOf(out.Turn.Content)))})
	}
	return cmds
}

// onToolResult gives the model a call's result once no other call of the
// turn is still running.
func (d Director) onToolResult(s *state.Run, c executor.Outcome, result event.PortResult) ([]executor.Command, error) {
	var in port.ToolsRunInput
	if err := json.Unmarshal(c.Intent.Data.(event.IntentData).Input, &in); err != nil {
		return nil, err
	}
	text := "the tool failed: "
	if !result.OK {
		text += result.Error.Message
	} else {
		var out port.ToolsRunOutput
		if err := json.Unmarshal(result.Output, &out); err != nil {
			return nil, err
		}
		text = contentText(out.Result.Content)
	}
	// A turn the director writes is stamped with its cause's time (§4.11).
	turn := event.Turn{Role: "user", Content: []event.Block{event.ToolResultBlock(in.Call.ID, text)}, At: c.Event.At}
	cmds := []executor.Command{executor.Append{Decision: event.TurnAppendedData{Turn: turn}}}
	for _, e := range s.InFlight {
		if e.Kind == event.IntentKind("tools", "run") {
			return cmds, nil
		}
	}
	return append(cmds, d.ask(s, 1)), nil
}

// contentText reads a ResultContent: a string as it is, anything else as
// its JSON.
func contentText(content json.RawMessage) string {
	var s string
	if json.Unmarshal(content, &s) == nil {
		return s
	}
	return string(content)
}
