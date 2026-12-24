package event

import "encoding/json"

type RunStartedData struct {
	DirectorRef       string            `json:"directorRef"`
	Trigger           Trigger           `json:"trigger"`
	DirectorHash      string            `json:"directorHash,omitzero"`
	Principal         string            `json:"principal,omitzero"`
	Sigs              []Proof           `json:"sigs,omitzero"`
	Labels            map[string]string `json:"labels,omitzero"`
	Pool              string            `json:"pool,omitzero"`
	ScheduleToStartMs int64             `json:"scheduleToStartMs,omitzero"`
}

type DirectorResolvedData struct {
	DirectorRef  string      `json:"directorRef"`
	DirectorHash string      `json:"directorHash"`
	Modules      []ModuleRef `json:"modules,omitzero"`
}

type RunCompletedData struct {
	Output *Ref `json:"output,omitzero"`
}

type RunFailedData struct {
	Error Failure `json:"error"`
}

type RunCancelledData struct{}

type CancelPropagatedData struct {
	StepID string `json:"stepId"`
	By     string `json:"by,omitzero"`
}

type StepStartedData struct {
	StepID  string `json:"stepId"`
	Attempt int    `json:"attempt"`
	Input   Ref    `json:"input"`
}

type StepCompletedData struct {
	StepID  string `json:"stepId"`
	Attempt int    `json:"attempt"`
	Output  Ref    `json:"output"`
	InputID string `json:"inputId,omitzero"`
}

type StepFailedData struct {
	StepID           string  `json:"stepId"`
	Attempt          int     `json:"attempt"`
	Error            Failure `json:"error"`
	RetriesExhausted bool    `json:"retriesExhausted"`
	RoutedTo         string  `json:"routedTo,omitzero"`
}

type StepAttemptScheduledData struct {
	StepID      string `json:"stepId"`
	NextAttempt int    `json:"nextAttempt"`
	TimerID     string `json:"timerId"`
	FireAt      string `json:"fireAt"`
}

type StepSkippedData struct {
	StepID string `json:"stepId"`
	By     string `json:"by,omitzero"`
}

type TimerSetData struct {
	TimerID string `json:"timerId"`
	At      string `json:"at"`
}

type TimerClearedData struct {
	TimerID string `json:"timerId"`
}

type SignalAwaitedData struct {
	StepID        string  `json:"stepId,omitzero"`
	SignalName    string  `json:"signalName"`
	CorrelationID *string `json:"correlationId,omitzero"`
}

type SignalAbandonedData SignalAwaitedData

type GateOpenedData struct {
	GateID    string          `json:"gateId"`
	Type      string          `json:"type"`
	StepID    string          `json:"stepId,omitzero"`
	Call      *ToolCall       `json:"call,omitzero"`
	Request   json.RawMessage `json:"request,omitzero"`
	Reason    *string         `json:"reason,omitzero"`
	ExpiresAt string          `json:"expiresAt,omitzero"`
	Parked    *Parked         `json:"parked,omitzero"`
}

// Parked marks the gate of a parked run, whose log its code does not fit: the
// hash that parked it and the one it last went on under, the same where it was
// no other. A node goes by nothing else of a gate.
type Parked struct {
	DirectorHash string `json:"directorHash"`
	WentOnHash   string `json:"wentOnHash"`
}

type GateClearedData struct {
	GateID string `json:"gateId"`
}

type ChildSpawnedData struct {
	StepID            string `json:"stepId,omitzero"`
	ChildRunID        string `json:"childRunId"`
	DirectorRef       string `json:"directorRef"`
	Input             Ref    `json:"input"`
	DirectorHash      string `json:"directorHash,omitzero"`
	Pool              string `json:"pool,omitzero"`
	ScheduleToStartMs int64  `json:"scheduleToStartMs,omitzero"`
}

// ChildCancelRequestedData asks a child to stop: by a cancel, or by Input
// where the child declares its module.
type ChildCancelRequestedData struct {
	ChildRunID string       `json:"childRunId"`
	Input      *CancelInput `json:"input,omitzero"`
}

// CancelInput is a module's input a child is asked to stop by, in place of
// a cancel. Kind is the input's, and Data what the module gives it.
type CancelInput struct {
	Kind string          `json:"kind"`
	Data json.RawMessage `json:"data"`
}

// MessageSentData is a message to the run's parent or to a live child of
// it: To is "parent" or the child's run id.
type MessageSentData struct {
	MessageID string          `json:"messageId"`
	To        string          `json:"to"`
	Message   json.RawMessage `json:"message"`
}

// ToParent is the To of a message a child sends its parent.
const ToParent = "parent"

type TurnAppendedData struct {
	Turn Turn `json:"turn"`
}

type TurnCompactedData struct {
	FromSeq   int64  `json:"fromSeq"`
	ToSeq     int64  `json:"toSeq"`
	Summary   []Turn `json:"summary"`
	Compactor string `json:"compactor"`
	Reason    string `json:"reason"`
}

type UsageRecordedData struct {
	Usage  TokenUsage         `json:"usage"`
	Source InferenceSourceRef `json:"source"`
}

type CheckpointData struct {
	Message string `json:"message"`
}

// ValuesErasedData is the node's record of an erasure (§3.7): Values names
// the values erased, and without it every value at or before the event is.
type ValuesErasedData struct {
	Values    []ValueRef `json:"values,omitzero"`
	Principal string     `json:"principal,omitzero"`
}

// ValueRef names one value of a log by the event's seq and its position,
// or bytes by their blob, wherever the log lists them (§3.7). The schema
// holds it to one form or the other; Path is a pointer since "" is a
// position.
type ValueRef struct {
	Seq  int64   `json:"seq,omitzero"`
	Path *string `json:"path,omitempty"`
	Blob string  `json:"blob,omitzero"`
}

func (RunStartedData) Kind() string           { return KindRunStarted }
func (DirectorResolvedData) Kind() string     { return KindDirectorResolved }
func (RunCompletedData) Kind() string         { return KindRunCompleted }
func (RunFailedData) Kind() string            { return KindRunFailed }
func (RunCancelledData) Kind() string         { return KindRunCancelled }
func (CancelPropagatedData) Kind() string     { return KindCancelPropagated }
func (StepStartedData) Kind() string          { return KindStepStarted }
func (StepCompletedData) Kind() string        { return KindStepCompleted }
func (StepFailedData) Kind() string           { return KindStepFailed }
func (StepAttemptScheduledData) Kind() string { return KindStepAttemptScheduled }
func (StepSkippedData) Kind() string          { return KindStepSkipped }
func (TimerSetData) Kind() string             { return KindTimerSet }
func (TimerClearedData) Kind() string         { return KindTimerCleared }
func (SignalAwaitedData) Kind() string        { return KindSignalAwaited }
func (SignalAbandonedData) Kind() string      { return KindSignalAbandoned }
func (GateOpenedData) Kind() string           { return KindGateOpened }
func (GateClearedData) Kind() string          { return KindGateCleared }
func (ChildSpawnedData) Kind() string         { return KindChildSpawned }
func (ChildCancelRequestedData) Kind() string { return KindChildCancelRequested }
func (MessageSentData) Kind() string          { return KindMessageSent }
func (TurnAppendedData) Kind() string         { return KindTurnAppended }
func (TurnCompactedData) Kind() string        { return KindTurnCompacted }
func (UsageRecordedData) Kind() string        { return KindUsageRecorded }
func (CheckpointData) Kind() string           { return KindCheckpoint }
func (ValuesErasedData) Kind() string         { return KindValuesErased }

// Position is a value's place: the event at Seq, and the path in its data.
type Position struct {
	Seq  int64  `json:"seq"`
	Path string `json:"path"`
}

// Position is the place a ref names; ok is false for one that names bytes.
func (r ValueRef) Position() (at Position, ok bool) {
	if r.Path == nil {
		return Position{}, false
	}
	return Position{r.Seq, *r.Path}, true
}

// Ref names the value at a position.
func (p Position) Ref() ValueRef { return ValueRef{Seq: p.Seq, Path: &p.Path} }
