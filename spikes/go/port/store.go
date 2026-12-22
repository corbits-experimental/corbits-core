// Package port holds the protocol's port wire shapes:
// the requests and results of the log store, lease and inbox, and the
// inputs and outputs of the driven ops this spike uses.
package port

import (
	"encoding/json"

	"intx/event"
)

// AppendRequest appends events at ExpectedSeq, or fences with none.
type AppendRequest struct {
	RunID       string        `json:"runId"`
	ExpectedSeq *int64        `json:"expectedSeq,omitzero"`
	Lease       int64         `json:"lease"`
	Events      []event.Event `json:"events"`
}

// AppendError is a store's refusal of an append.
type AppendError string

const (
	LeaseLost        AppendError = "LeaseLost"
	SequenceConflict AppendError = "SequenceConflict"
	DuplicateEvent   AppendError = "DuplicateEvent"
	ChainBroken      AppendError = "ChainBroken"
	RunErased        AppendError = "RunErased"
	// TooLarge refuses the event at Index of the request.
	TooLarge AppendError = "TooLarge"
)

// AppendResult is { ok: true, head, owed? } or { ok: false, error }.
type AppendResult struct {
	OK    bool        `json:"ok"`
	Head  int64       `json:"head"`
	Owed  bool        `json:"owed,omitzero"`
	Error AppendError `json:"error,omitzero"`
	Index int         `json:"index,omitzero"`
}

// MarshalJSON writes an append's answer as the port spells it: a head only
// when it was taken, and an index only for an event too large.
func (r AppendResult) MarshalJSON() ([]byte, error) {
	out := map[string]any{"ok": r.OK}
	switch {
	case r.OK:
		out["head"] = r.Head
		if r.Owed {
			out["owed"] = true
		}
	default:
		out["error"] = r.Error
		if r.Error == TooLarge {
			out["index"] = r.Index
		}
	}
	return json.Marshal(out)
}

type ReadRequest struct {
	RunID   string `json:"runId"`
	FromSeq int64  `json:"fromSeq,omitzero"`
	// Limit is the most events to answer, nil for no limit.
	Limit *int `json:"limit,omitzero"`
	// MaxBytes is the most bytes of JSON to answer, though always one event.
	MaxBytes int `json:"maxBytes,omitzero"`
}

type HeadRequest struct {
	RunID string `json:"runId"`
}

type AcquireRequest struct {
	RunID      string `json:"runId"`
	ExecutorID string `json:"executorId"`
	TTLMs      int64  `json:"ttlMs"`
}

// AcquireResult is the lease, or who holds it, or that it is retired.
type AcquireResult struct {
	OK        bool   `json:"ok"`
	Lease     int64  `json:"lease,omitzero"`
	ExpiresAt string `json:"expiresAt,omitzero"`
	HeldBy    string `json:"heldBy,omitzero"`
	Retired   bool   `json:"retired,omitzero"`
}

type RenewRequest struct {
	RunID string `json:"runId"`
	Lease int64  `json:"lease"`
	TTLMs int64  `json:"ttlMs"`
}

type RenewResult struct {
	OK        bool   `json:"ok"`
	ExpiresAt string `json:"expiresAt,omitzero"`
	Error     string `json:"error,omitzero"`
}

type ReleaseRequest struct {
	RunID      string `json:"runId"`
	Lease      int64  `json:"lease"`
	Unfinished bool   `json:"unfinished,omitzero"`
	Retire     bool   `json:"retire,omitzero"`
}

// ReleaseResult is { ok: true }, or LeaseLost for a lease that is not the
// run's newest.
type ReleaseResult struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitzero"`
}

// AbandonedRequest asks for the leases that ran out, or that of RunID.
type AbandonedRequest struct {
	Limit int    `json:"limit"`
	RunID string `json:"runId,omitzero"`
}

// Abandoned is a run whose lease ran out WaitedMs ago, or was released
// unfinished then, and nobody has taken since.
type Abandoned struct {
	RunID    string `json:"runId"`
	Lease    int64  `json:"lease"`
	WaitedMs int64  `json:"waitedMs"`
}

// Holder is who holds a run's lease.
type Holder struct {
	ExecutorID string `json:"executorId"`
	Lease      int64  `json:"lease"`
	ExpiresAt  string `json:"expiresAt"`
}

// ListRunsRequest asks for runs in the order of their last append, or with
// Newest the last first.
type ListRunsRequest struct {
	Cursor *string           `json:"cursor,omitzero"`
	Limit  *int              `json:"limit,omitzero"`
	Live   bool              `json:"live,omitzero"`
	Newest bool              `json:"newest,omitzero"`
	Labels map[string]string `json:"labels,omitzero"`
}

type ListRunsResult struct {
	RunIDs []string `json:"runIds"`
	Cursor string   `json:"cursor,omitzero"`
}

// NewInput is an input before the executor gives it an envelope.
type NewInput struct {
	Kind string      `json:"kind"`
	Data event.Input `json:"data"`
	// Blobs names the values and bytes the input holds in the run's blobs.
	Blobs []event.BlobEntry `json:"blobs,omitzero"`
}

func (n *NewInput) UnmarshalJSON(b []byte) error {
	var raw struct {
		Kind  string            `json:"kind"`
		Data  json.RawMessage   `json:"data"`
		Blobs []event.BlobEntry `json:"blobs"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	in, err := event.DecodeInput(raw.Kind, raw.Data)
	if err != nil {
		return err
	}
	n.Kind, n.Data, n.Blobs = raw.Kind, in, raw.Blobs
	return nil
}

// ParseInput checks raw as an input someone may push, and decodes it.
func ParseInput(c *event.Codec, raw json.RawMessage) (NewInput, error) {
	if err := c.CheckValue("NewInput", raw); err != nil {
		return NewInput{}, err
	}
	if err := event.CheckDepth(raw); err != nil {
		return NewInput{}, err
	}
	var in NewInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return NewInput{}, &event.Invalid{Issues: []string{err.Error()}}
	}
	if misfit, ok := in.Data.(event.Misfit); ok {
		return NewInput{}, &event.Invalid{Issues: []string{misfit.Why.Error()}}
	}
	return in, nil
}

type PushRequest struct {
	RunID     string   `json:"runId"`
	Input     NewInput `json:"input"`
	NotBefore string   `json:"notBefore,omitzero"`
}

type PushResult struct {
	OK    bool           `json:"ok"`
	Error *event.Failure `json:"error,omitzero"`
}

type PullRequest struct {
	RunID  string `json:"runId"`
	Max    int    `json:"max"`
	WaitMs int64  `json:"waitMs,omitzero"`
	// MaxBytes is the most bytes of JSON to answer, though always one input.
	MaxBytes int `json:"maxBytes,omitzero"`
}

// WaitingRequest asks for the runs with an input due, or RunID alone.
type WaitingRequest struct {
	Limit int    `json:"limit"`
	RunID string `json:"runId,omitzero"`
}

// Waiting is a run whose earliest input fell due WaitedMs ago.
type Waiting struct {
	RunID    string `json:"runId"`
	WaitedMs int64  `json:"waitedMs"`
}

type AckRequest struct {
	RunID    string   `json:"runId"`
	InputIDs []string `json:"inputIds"`
}

// RunClosed is a write into a run a node closed: its content is erased, or
// the run deleted, and no more is taken.
type RunClosed struct{ RunID string }

func (e *RunClosed) Error() string { return e.Failure().Message }

// Failure is the refusal as the protocol spells it.
func (e *RunClosed) Failure() event.Failure {
	return event.Failure{Code: "run-closed", Message: "run " + e.RunID + " is closed: it was erased or deleted, and takes nothing more"}
}
