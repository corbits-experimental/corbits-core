package event

import (
	"encoding/json"
	"fmt"
	"slices"
)

// Input is the data of an input event: every input carries its id.
type Input interface {
	Data
	ID() string
}

type InputMessageData struct {
	InputID   string          `json:"inputId"`
	Message   json.RawMessage `json:"message"`
	Principal string          `json:"principal,omitzero"`
	Sigs      []Proof         `json:"sigs,omitzero"`
}

type InputSignalData struct {
	InputID       string          `json:"inputId"`
	SignalName    string          `json:"signalName"`
	SignalID      string          `json:"signalId"`
	Payload       json.RawMessage `json:"payload,omitzero"`
	CorrelationID *string         `json:"correlationId,omitzero"`
	Principal     string          `json:"principal,omitzero"`
	Sigs          []Proof         `json:"sigs,omitzero"`
}

type InputCancelData struct {
	InputID   string  `json:"inputId"`
	Reason    string  `json:"reason"`
	Origin    string  `json:"origin"`
	Principal string  `json:"principal,omitzero"`
	Sigs      []Proof `json:"sigs,omitzero"`
}

type InputTimerData struct {
	InputID string `json:"inputId"`
	TimerID string `json:"timerId"`
}

type InputAnswerData struct {
	InputID string     `json:"inputId"`
	GateID  string     `json:"gateId"`
	Answer  GateAnswer `json:"answer"`
}

// InputChildEndedData is a child's end, pushed by its node to its parent
// (§3.3).
type InputChildEndedData struct {
	InputID    string   `json:"inputId"`
	ChildRunID string   `json:"childRunId"`
	End        ChildEnd `json:"end"`
}

// ChildEnd is how a child ended: its status, the output of a completed
// child, the error of a failed one, and what its tree spent.
type ChildEnd struct {
	Status string        `json:"status"`
	Output *Ref          `json:"output,omitzero"`
	Error  *Failure      `json:"error,omitzero"`
	Usage  []SourceUsage `json:"usage,omitzero"`
}

type InputRefusedData struct {
	InputID string `json:"inputId"`
	Of      string `json:"kind"`
	Code    string `json:"code"`
	Rule    string `json:"rule,omitzero"`
	Message string `json:"message"`
}

func (InputMessageData) Kind() string    { return KindInputMessage }
func (InputSignalData) Kind() string     { return KindInputSignal }
func (InputCancelData) Kind() string     { return KindInputCancel }
func (InputTimerData) Kind() string      { return KindInputTimer }
func (InputAnswerData) Kind() string     { return KindInputAnswer }
func (InputChildEndedData) Kind() string { return KindInputChildEnded }
func (InputRefusedData) Kind() string    { return KindInputRefused }

func (d InputMessageData) ID() string    { return d.InputID }
func (d InputSignalData) ID() string     { return d.InputID }
func (d InputCancelData) ID() string     { return d.InputID }
func (d InputTimerData) ID() string      { return d.InputID }
func (d InputAnswerData) ID() string     { return d.InputID }
func (d InputChildEndedData) ID() string { return d.InputID }
func (d InputRefusedData) ID() string    { return d.InputID }

// TimerInputID is the input id a timer fires with (§3.2).
func TimerInputID(timerID string) string { return "_timer-" + timerID }

// NodeIDs begins every id a node mints.
const NodeIDs = "_"

// FromRun is the run of its tree a message came from, or "".
func (d InputMessageData) FromRun() string {
	var m struct {
		FromRunID string `json:"fromRunId"`
	}
	_ = json.Unmarshal(d.Message, &m)
	return m.FromRunID
}

// Misfit is an input queued with data its kind does not take, as an inbox
// may hold it for a writer that did not check. An executor pulls it all the
// same, to record it refused; Why is what is wrong with it.
type Misfit struct {
	kind, inputID string
	Raw           json.RawMessage
	Why           error
}

func (d Misfit) Kind() string                 { return d.kind }
func (d Misfit) ID() string                   { return d.inputID }
func (d Misfit) MarshalJSON() ([]byte, error) { return d.Raw, nil }

// DecodeInput decodes the data of an input as its kind, or as a Misfit
// when it is not that. It fails for data with no id to refuse it by.
func DecodeInput(kind string, data []byte) (Input, error) {
	if Classify(kind).Class != ClassInput {
		return nil, fmt.Errorf("%s is not an input kind", kind)
	}
	d, err := DecodeData(kind, data)
	if in, ok := d.(Input); err == nil && ok {
		return in, nil
	}
	var named struct{ InputID string }
	if json.Unmarshal(data, &named) != nil || named.InputID == "" {
		return nil, err
	}
	return Misfit{kind, named.InputID, slices.Clone(data), err}, nil
}
