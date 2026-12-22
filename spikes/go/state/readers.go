package state

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"

	"intx/event"
	"intx/name"
)

// ParentTrigger is the trigger type of a run its parent spawned.
const ParentTrigger = "parent"

// ParentLink is what a child's trigger says of the run that spawned it.
type ParentLink struct {
	ParentRunID string    `json:"parentRunId"`
	StepID      string    `json:"stepId,omitzero"`
	Input       event.Ref `json:"input"`
}

// Parent is the run that spawned this one; ok is false for a run nothing
// spawned and for a trigger that only looks like a parent's.
func (s *Run) Parent() (link ParentLink, ok bool) { return ParentOf(s.Status.Trigger) }

// ParentOf is the parent a trigger names, if a parent's spawn is what
// triggered the run.
func ParentOf(t *event.Trigger) (link ParentLink, ok bool) {
	if t == nil || t.Type != ParentTrigger {
		return ParentLink{}, false
	}
	var raw struct {
		ParentRunID *string `json:"parentRunId"`
		StepID      *string `json:"stepId"`
		Input       *struct {
			Ref *string `json:"ref"`
		} `json:"input"`
	}
	if json.Unmarshal(t.Payload, &raw) != nil || raw.ParentRunID == nil || raw.Input == nil || raw.Input.Ref == nil {
		return ParentLink{}, false
	}
	if !name.IsID(*raw.ParentRunID) || (raw.StepID != nil && !name.IsID(*raw.StepID)) {
		return ParentLink{}, false
	}
	link = ParentLink{ParentRunID: *raw.ParentRunID, Input: event.Ref{Ref: *raw.Input.Ref}}
	if raw.StepID != nil {
		link.StepID = *raw.StepID
	}
	return link, true
}

// SpawnOrder lists the children in the order they were spawned.
func (s *Run) SpawnOrder() []Child {
	return slices.SortedFunc(maps.Values(s.Children), func(a, b Child) int { return cmp.Compare(a.SpawnedSeq, b.SpawnedSeq) })
}

// ChildrenToLookUp lists the children whose end the run has not recorded.
func (s *Run) ChildrenToLookUp() []string {
	ids := []string{}
	if s.Status.RunID == "" {
		return ids
	}
	for _, c := range s.SpawnOrder() {
		if c.Status == "" {
			ids = append(ids, c.ChildRunID)
		}
	}
	return ids
}

// TreeUsage is what the run and its ended children's trees spent, by source.
func (s *Run) TreeUsage() []event.SourceUsage {
	rows := slices.Clone(s.Usage.BySource)
	for _, c := range s.SpawnOrder() {
		for _, row := range c.Usage {
			rows = addUsage(rows, row)
		}
	}
	return rows
}

// TotalUsage is what the run itself spent, over every source.
func (s *Run) TotalUsage() event.TokenUsage {
	var sum event.TokenUsage
	for _, row := range s.Usage.BySource {
		sum = sum.Add(row.Usage)
	}
	return sum
}

func addUsage(rows []event.SourceUsage, more event.SourceUsage) []event.SourceUsage {
	for i, row := range rows {
		if row.SourceID == more.SourceID && sameOptional(row.Model, more.Model) {
			rows[i].Usage = row.Usage.Add(more.Usage)
			return rows
		}
	}
	return append(rows, more)
}

// LastReply is the text of the last assistant turn.
func (s *Run) LastReply() (string, bool) {
	for _, entry := range slices.Backward(s.Conversation) {
		if entry.Turn.Role == "assistant" {
			return event.TextOf(entry.Turn.Content), true
		}
	}
	return "", false
}

// ToolResult is a tool's answer in the conversation, with its call's name.
type ToolResult struct {
	CallID  string          `json:"callId"`
	Name    string          `json:"name"`
	IsError bool            `json:"isError"`
	Text    string          `json:"text"`
	Content json.RawMessage `json:"content"`
}

// ToolResults lists every tool result of the conversation in order.
func (s *Run) ToolResults() []ToolResult {
	names, found := map[string]string{}, []ToolResult{}
	for _, entry := range s.Conversation {
		for _, b := range entry.Turn.Content {
			if call, ok := b.ToolCall(); ok {
				names[call.ID] = call.Name
			}
			var r struct {
				Type    string          `json:"type"`
				CallID  string          `json:"callId"`
				IsError bool            `json:"isError"`
				Content json.RawMessage `json:"content"`
			}
			if json.Unmarshal(b, &r) != nil || r.Type != "tool_result" {
				continue
			}
			found = append(found, ToolResult{r.CallID, names[r.CallID], r.IsError, event.ContentText(r.Content), r.Content})
		}
	}
	return found
}

// AnsweredGate is a gate, how it was answered and when.
type AnsweredGate struct {
	Gate       Gate             `json:"gate"`
	Answer     event.GateAnswer `json:"answer"`
	AnsweredAt string           `json:"answeredAt"`
}

// Answers lists the gates a log answered, in the order of the answers.
func Answers(events []event.Event) []AnsweredGate {
	opened, found := map[string]Gate{}, []AnsweredGate{}
	for _, e := range events {
		switch d := e.Data.(type) {
		case event.GateOpenedData:
			opened[d.GateID] = Gate{GateOpenedData: d, OpenedAt: e.At}
		case event.InputAnswerData:
			if gate, ok := opened[d.GateID]; ok {
				answer := d.Answer
				answer.Sigs = nil
				found = append(found, AnsweredGate{gate, answer, e.At})
			}
		}
	}
	return found
}

// OpenGate is a gate open somewhere in a tree of runs.
type OpenGate struct {
	Gate
	RunID       string `json:"runId"`
	ParentRunID string `json:"parentRunId,omitzero"`
	DirectorRef string `json:"directorRef"`
}

// OpenGates lists the gates open in the runs that have not ended.
func OpenGates(tree []*Run) []OpenGate {
	open := []OpenGate{}
	for _, s := range tree {
		if s.Status.RunID == "" || s.Ended() {
			continue
		}
		link, _ := s.Parent()
		for _, g := range s.Gates {
			open = append(open, OpenGate{g, s.Status.RunID, link.ParentRunID, s.Status.DirectorRef})
		}
	}
	return open
}
