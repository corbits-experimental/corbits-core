package port

import (
	"encoding/json"

	"intx/event"
)

// Context names the run and intent a driven call serves (§4.4).
type Context struct {
	RunID       string            `json:"runId"`
	IntentID    string            `json:"intentId"`
	Key         string            `json:"key,omitzero"`
	DirectorRef string            `json:"directorRef"`
	Principal   string            `json:"principal,omitzero"`
	Labels      map[string]string `json:"labels,omitzero"`
	ParentRunID string            `json:"parentRunId,omitzero"`
	// Bytes reads the blobs a call's input names.
	Bytes BytesReader `json:"-"`
}

// Aborted is the failure every driven op answers an aborted call with.
func Aborted() event.Failure { return event.Failure{Code: "aborted", Message: "aborted"} }

// InferenceIssued is inference.complete as a director issues it: how much
// of the conversation to send, then turns of its own.
type InferenceIssued struct {
	Source       event.InferenceSourceRef `json:"source"`
	Conversation *int                     `json:"conversation,omitzero"`
	Turns        []event.Turn             `json:"turns,omitzero"`
	Tools        []event.ToolDefinition   `json:"tools"`
	Options      json.RawMessage          `json:"options,omitzero"`
}

// InferenceInput is inference.complete as the port receives it.
type InferenceInput struct {
	Source  event.InferenceSourceRef `json:"source"`
	Turns   []event.Turn             `json:"turns"`
	Tools   []event.ToolDefinition   `json:"tools"`
	Options json.RawMessage          `json:"options,omitzero"`
}

type InferenceOutput struct {
	Turn       event.Turn                `json:"turn"`
	Usage      event.TokenUsage          `json:"usage"`
	StopReason string                    `json:"stopReason"`
	Served     *event.InferenceSourceRef `json:"served,omitzero"`
}

type ToolsRunInput struct {
	Call   event.ToolCall    `json:"call"`
	Grants []json.RawMessage `json:"grants"`
}

type ToolsRunOutput struct {
	Result ToolResult `json:"result"`
}

// ToolResult is a tool's answer; a tool's own failure is IsError, never a
// Failure.
type ToolResult struct {
	CallID  string          `json:"callId"`
	Content json.RawMessage `json:"content"`
	Detail  json.RawMessage `json:"detail,omitzero"`
	IsError *bool           `json:"isError,omitzero"`
	Error   *ToolError      `json:"error,omitzero"`
	Pending *struct {
		Request json.RawMessage `json:"request,omitzero"`
	} `json:"pending,omitzero"`
}

type ToolError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	// Retryable and RetryAfterMs are the tool's own word on trying again, nil
	// where it says nothing.
	Retryable    *bool    `json:"retryable,omitzero"`
	RetryAfterMs *float64 `json:"retryAfterMs,omitzero"`
}

type ToolsListOutput struct {
	Tools []event.ToolDefinition `json:"tools"`
}

type SidecarRef struct {
	SidecarID string `json:"sidecarId"`
}

// DeliverIssued is isolation.deliver as a director issues it and the
// intent records it: the envelope named by its hash, never the envelope.
type DeliverIssued struct {
	SidecarID    string `json:"sidecarId"`
	EnvelopeHash string `json:"envelopeHash"`
	Name         string `json:"name"`
}

// DeliverInput is isolation.deliver as the port receives it.
type DeliverInput struct {
	SidecarID string `json:"sidecarId"`
	Name      string `json:"name"`
	Envelope  string `json:"envelope"`
}

// Sealed is secrets.seal's output; the outcome records its hash alone.
type Sealed struct {
	Envelope     string `json:"envelope,omitzero"`
	EnvelopeHash string `json:"envelopeHash"`
}
