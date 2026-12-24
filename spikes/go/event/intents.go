package event

import "encoding/json"

// IntentData is an intent of a kernel op or a module op. Input is the
// issued input, typed per op by package port; the schema closes it.
type IntentData struct {
	kind     string
	IntentID string          `json:"intentId"`
	Key      string          `json:"key,omitzero"`
	Input    json.RawMessage `json:"input"`
}

// OutcomeData answers the intent of the same id.
type OutcomeData struct {
	kind     string
	IntentID string     `json:"intentId"`
	Result   PortResult `json:"result"`
}

// PortResult is { ok: true, output } or { ok: false, error }.
type PortResult struct {
	OK     bool            `json:"ok"`
	Output json.RawMessage `json:"output,omitzero"`
	Error  *Failure        `json:"error,omitzero"`
}

// Succeeded and Failed build a PortResult.
func Succeeded(output json.RawMessage) PortResult { return PortResult{OK: true, Output: output} }
func Failed(f Failure) PortResult                 { return PortResult{Error: &f} }

// NewIntent builds the intent of port.op.
func NewIntent(port, op, intentID string, input json.RawMessage) IntentData {
	return IntentData{kind: IntentKind(port, op), IntentID: intentID, Input: input}
}

// NewOutcome builds the outcome answering an intent of kind intentKind.
func NewOutcome(intentKind, intentID string, result PortResult) OutcomeData {
	return OutcomeData{kind: "outcome" + intentKind[len("intent"):], IntentID: intentID, Result: result}
}

func (d IntentData) Kind() string  { return d.kind }
func (d OutcomeData) Kind() string { return d.kind }

// ModuleDecisionData is a module's decision; Data is its slot.
type ModuleDecisionData struct {
	kind string
	Data json.RawMessage `json:"data"`
}

// ModuleInputData is a module's input; Data is its slot.
type ModuleInputData struct {
	kind      string
	InputID   string          `json:"inputId"`
	Principal string          `json:"principal,omitzero"`
	Sigs      []Proof         `json:"sigs,omitzero"`
	Data      json.RawMessage `json:"data"`
}

func (d ModuleDecisionData) Kind() string { return d.kind }
func (d ModuleInputData) Kind() string    { return d.kind }
func (d ModuleInputData) ID() string      { return d.InputID }

// NewModuleInput is the input of a module's kind, under an input id.
func NewModuleInput(kind, inputID string, data json.RawMessage) ModuleInputData {
	return ModuleInputData{kind: kind, InputID: inputID, Data: data}
}
