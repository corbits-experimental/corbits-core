package durable

import (
	"bytes"
	"encoding/json"

	"intx/event"
	"intx/schema"
)

// record is what step.started says of a step: what it asks for and every
// choice that decides what becomes of it.
type record struct {
	N int64 `json:"n,omitzero"`
	asks
	Retry      *retry      `json:"retry,omitzero"`
	TimeoutMs  int64       `json:"timeoutMs,omitzero"`
	Idempotent bool        `json:"idempotent,omitzero"`
	Undo       *undoRecord `json:"undo,omitzero"`
}

// asks holds exactly one key, but in the record of a step that awaits an
// undo, whose key is the record's undo.
type asks struct {
	Call    *callAsk   `json:"call,omitzero"`
	Op      *opAsk     `json:"op,omitzero"`
	Child   *childAsk  `json:"child,omitzero"`
	Prompt  *promptAsk `json:"prompt,omitzero"`
	Gate    *gateAsk   `json:"gate,omitzero"`
	Signal  *signalAsk `json:"signal,omitzero"`
	Message *struct{}  `json:"message,omitzero"`
	Input   *inputAsk  `json:"input,omitzero"`
	Sleep   *sleepAsk  `json:"sleep,omitzero"`
	Until   *untilAsk  `json:"until,omitzero"`
	Now     *struct{}  `json:"now,omitzero"`
	Stop    *struct{}  `json:"stop,omitzero"`
}

type (
	callAsk struct {
		Tool string          `json:"tool"`
		With json.RawMessage `json:"with"`
	}
	opAsk struct {
		Module string          `json:"module"`
		Op     string          `json:"op"`
		With   json.RawMessage `json:"with"`
	}
	childAsk struct {
		Director string          `json:"director"`
		Hash     string          `json:"hash,omitzero"`
		With     json.RawMessage `json:"with"`
	}
	promptAsk struct {
		Source       event.InferenceSourceRef `json:"source"`
		Instructions string                   `json:"instructions"`
		About        string                   `json:"about"`
	}
	gateAsk struct {
		Type    string          `json:"type"`
		Request json.RawMessage `json:"request,omitzero"`
	}
	signalAsk struct {
		Name string  `json:"name"`
		Of   *string `json:"of,omitzero"`
	}
	inputAsk struct {
		Kind string `json:"kind"`
	}
	sleepAsk struct {
		Ms int64 `json:"ms"`
	}
	untilAsk struct {
		At string `json:"at"`
	}
)

type retry struct {
	Attempts     int      `json:"attempts"`
	BackoffMs    int64    `json:"backoffMs"`
	MaxBackoffMs *int64   `json:"maxBackoffMs,omitzero"`
	Only         []string `json:"only,omitempty"`
	Unless       []string `json:"unless,omitempty"`
}

// undoRecord is the record of the step that takes an effect back, and the
// key of its arguments the step's output is sent as. Or it is what a step
// asks for that awaits the undo of Step, and holds nothing else.
type undoRecord struct {
	record
	OutputAs *string `json:"outputAs,omitzero"`
	Step     *string `json:"step,omitzero"`
}

// kinds counts the keys of what a step asks for.
func (a asks) kinds() int {
	n := 0
	for _, there := range []bool{
		a.Call != nil, a.Op != nil, a.Child != nil, a.Prompt != nil, a.Gate != nil, a.Signal != nil,
		a.Message != nil, a.Input != nil, a.Sleep != nil, a.Until != nil, a.Now != nil, a.Stop != nil,
	} {
		if there {
			n++
		}
	}
	return n
}

// acts says whether the step does something outside its run, which an
// attempt that failed may have done all the same.
func (a asks) acts() bool { return a.Call != nil || a.Op != nil || a.Prompt != nil || a.Child != nil }

// undoes is the step whose undo a step awaits. The key undo says so only
// where no other kind stands beside it: there it is the step's own undo.
func (r record) undoes() (step string, ok bool) {
	if r.Undo == nil || r.Undo.Step == nil || r.kinds() > 0 {
		return "", false
	}
	return *r.Undo.Step, true
}

func (r record) isUndoing() bool {
	_, ok := r.undoes()
	return ok
}

// with is where a call, an op or a child has its arguments, or nil.
func (a asks) with() *json.RawMessage {
	switch {
	case a.Call != nil:
		return &a.Call.With
	case a.Op != nil:
		return &a.Op.With
	case a.Child != nil:
		return &a.Child.With
	}
	return nil
}

// same says whether a step that asks for a is the log's own, which asked for
// b. Only what is named here counts: the policy around it may change under a
// live run, and a log may hold a key this version does not know.
func (a record) same(b record) bool {
	if step, ok := a.undoes(); ok {
		of, ok := b.undoes()
		return ok && step == of
	}
	return a.asks.same(b.asks)
}

func (a asks) same(b asks) bool {
	switch {
	case a.Call != nil && b.Call != nil:
		return a.Call.Tool == b.Call.Tool && equalJSON(a.Call.With, b.Call.With)
	case a.Op != nil && b.Op != nil:
		return a.Op.Module == b.Op.Module && a.Op.Op == b.Op.Op && equalJSON(a.Op.With, b.Op.With)
	case a.Child != nil && b.Child != nil:
		return a.Child.Director == b.Child.Director && equalJSON(a.Child.With, b.Child.With)
	case a.Prompt != nil && b.Prompt != nil:
		return a.Prompt.About == b.Prompt.About
	case a.Gate != nil && b.Gate != nil:
		return a.Gate.Type == b.Gate.Type
	case a.Signal != nil && b.Signal != nil:
		return a.Signal.Name == b.Signal.Name && sameOptional(a.Signal.Of, b.Signal.Of)
	case a.Input != nil && b.Input != nil:
		return a.Input.Kind == b.Input.Kind
	case a.Sleep != nil || a.Until != nil:
		return b.Sleep != nil || b.Until != nil
	}
	return a.Message != nil && b.Message != nil || a.Now != nil && b.Now != nil
}

// sameUndo says whether what undoes a step is what the log's record has for
// it, told the output under the same name.
func (a record) sameUndo(b record) bool {
	return b.Undo != nil && !b.isUndoing() && sameOptional(a.Undo.OutputAs, b.Undo.OutputAs) && a.Undo.asks.same(b.Undo.asks)
}

func sameOptional(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// equalJSON says whether two values, numbers written as doubles, are one.
func equalJSON(a, b json.RawMessage) bool { return bytes.Equal(a, b) || schema.EqualJSON(a, b) }

// Codes a failed attempt leaves in doubt: it may have had its effect.
var inDoubt = map[string]bool{"timeout": true, "interrupted": true, "aborted": true, "port-error": true}
