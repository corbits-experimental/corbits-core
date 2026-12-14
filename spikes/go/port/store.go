// Package port holds the protocol's port wire shapes:
// the requests and results of the log store, lease and inbox, and the
// inputs and outputs of the driven ops this spike uses.
package port

import (
	"encoding/json"
	"fmt"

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
)

// AppendResult is { ok: true, head, owed? } or { ok: false, error }.
type AppendResult struct {
	OK    bool        `json:"ok"`
	Head  int64       `json:"head"`
	Owed  bool        `json:"owed,omitzero"`
	Error AppendError `json:"error,omitzero"`
}

type ReadRequest struct {
	RunID   string `json:"runId"`
	FromSeq int64  `json:"fromSeq,omitzero"`
	Limit   int    `json:"limit,omitzero"`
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

type AbandonedRequest struct {
	Limit int `json:"limit"`
}

// NewInput is an input before the executor gives it an envelope.
type NewInput struct {
	Kind string      `json:"kind"`
	Data event.Input `json:"data"`
}

func (n *NewInput) UnmarshalJSON(b []byte) error {
	var raw struct {
		Kind string          `json:"kind"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	d, err := event.DecodeData(raw.Kind, raw.Data)
	if err != nil {
		return err
	}
	in, ok := d.(event.Input)
	if !ok || event.Classify(raw.Kind).Class != event.ClassInput {
		return fmt.Errorf("%s is not an input kind", raw.Kind)
	}
	n.Kind, n.Data = raw.Kind, in
	return nil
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
}

type AckRequest struct {
	RunID    string   `json:"runId"`
	InputIDs []string `json:"inputIds"`
}
