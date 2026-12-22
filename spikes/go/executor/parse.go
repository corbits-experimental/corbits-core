package executor

import (
	"encoding/json"
	"fmt"

	"intx/event"
)

// command is a Command as JSON spells it.
type command struct {
	Type  string `json:"type"`
	Event *struct {
		Kind string          `json:"kind"`
		Data json.RawMessage `json:"data"`
	} `json:"event"`
	Port     string          `json:"port"`
	Op       string          `json:"op"`
	Input    json.RawMessage `json:"input"`
	IntentID string          `json:"intentId"`
	Key      string          `json:"key"`
	Kind     string          `json:"kind"`
	Data     json.RawMessage `json:"data"`
	Output   *event.Ref      `json:"output"`
	Error    *event.Failure  `json:"error"`
}

// ParseCommands reads commands as JSON spells them, as a director in
// another process, or a script, returns them.
func ParseCommands(raws []json.RawMessage) ([]Command, error) {
	out := make([]Command, len(raws))
	for i, raw := range raws {
		var c command
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, err
		}
		switch {
		case c.Type == "append" && c.Event != nil:
			out[i] = Append{Decision: NewDraft(c.Event.Kind, c.Event.Data)}
		case c.Type == "issue":
			out[i] = Issue{Port: c.Port, Op: c.Op, Input: c.Input, IntentID: c.IntentID}
		case c.Type == "complete":
			out[i] = Complete{Output: c.Output}
		case c.Type == "fail" && c.Error != nil:
			out[i] = Fail{Error: *c.Error}
		case c.Type == "module":
			out[i] = Module{Kind: c.Kind, Data: c.Data, IntentID: c.IntentID, Key: c.Key}
		default:
			return nil, fmt.Errorf("command %s is not one a director returns", raw)
		}
	}
	return out, nil
}
