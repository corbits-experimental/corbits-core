package event

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

// Class is one of the four classes every event belongs to.
type Class string

const (
	ClassDecision Class = "decision"
	ClassIntent   Class = "intent"
	ClassOutcome  Class = "outcome"
	ClassInput    Class = "input"
)

// Kernel kinds.
const (
	KindRunStarted           = "run.started"
	KindDirectorResolved     = "director.resolved"
	KindRunCompleted         = "run.completed"
	KindRunFailed            = "run.failed"
	KindRunCancelled         = "run.cancelled"
	KindCancelPropagated     = "cancel.propagated"
	KindStepStarted          = "step.started"
	KindStepCompleted        = "step.completed"
	KindStepFailed           = "step.failed"
	KindStepAttemptScheduled = "step.attemptScheduled"
	KindStepSkipped          = "step.skipped"
	KindTimerSet             = "timer.set"
	KindTimerCleared         = "timer.cleared"
	KindSignalAwaited        = "signal.awaited"
	KindSignalAbandoned      = "signal.abandoned"
	KindGateOpened           = "gate.opened"
	KindGateCleared          = "gate.cleared"
	KindChildSpawned         = "child.spawned"
	KindChildCancelRequested = "child.cancelRequested"
	KindMessageSent          = "message.sent"
	KindTurnAppended         = "turn.appended"
	KindTurnCompacted        = "turn.compacted"
	KindUsageRecorded        = "usage.recorded"
	KindCheckpoint           = "checkpoint"
	KindValuesErased         = "values.erased"

	KindInputMessage    = "input.message"
	KindInputSignal     = "input.signal"
	KindInputCancel     = "input.cancel"
	KindInputTimer      = "input.timer"
	KindInputAnswer     = "input.answer"
	KindInputChildEnded = "input.childEnded"
	KindInputRefused    = "input.refused"
)

// kernelKind is what the kind names of a kernel decision or input: its
// class and how its data decodes.
type kernelKind struct {
	class  Class
	decode func([]byte) (Data, error)
}

// kernel is every kernel decision and input kind. The
// kernel's intents and outcomes are read from portOps.
var kernel = map[string]kernelKind{
	KindRunStarted:           {ClassDecision, decodeAs[RunStartedData]},
	KindDirectorResolved:     {ClassDecision, decodeAs[DirectorResolvedData]},
	KindRunCompleted:         {ClassDecision, decodeAs[RunCompletedData]},
	KindRunFailed:            {ClassDecision, decodeAs[RunFailedData]},
	KindRunCancelled:         {ClassDecision, decodeAs[RunCancelledData]},
	KindCancelPropagated:     {ClassDecision, decodeAs[CancelPropagatedData]},
	KindStepStarted:          {ClassDecision, decodeAs[StepStartedData]},
	KindStepCompleted:        {ClassDecision, decodeAs[StepCompletedData]},
	KindStepFailed:           {ClassDecision, decodeAs[StepFailedData]},
	KindStepAttemptScheduled: {ClassDecision, decodeAs[StepAttemptScheduledData]},
	KindStepSkipped:          {ClassDecision, decodeAs[StepSkippedData]},
	KindTimerSet:             {ClassDecision, decodeAs[TimerSetData]},
	KindTimerCleared:         {ClassDecision, decodeAs[TimerClearedData]},
	KindSignalAwaited:        {ClassDecision, decodeAs[SignalAwaitedData]},
	KindSignalAbandoned:      {ClassDecision, decodeAs[SignalAbandonedData]},
	KindGateOpened:           {ClassDecision, decodeAs[GateOpenedData]},
	KindGateCleared:          {ClassDecision, decodeAs[GateClearedData]},
	KindChildSpawned:         {ClassDecision, decodeAs[ChildSpawnedData]},
	KindChildCancelRequested: {ClassDecision, decodeAs[ChildCancelRequestedData]},
	KindMessageSent:          {ClassDecision, decodeAs[MessageSentData]},
	KindTurnAppended:         {ClassDecision, decodeAs[TurnAppendedData]},
	KindTurnCompacted:        {ClassDecision, decodeAs[TurnCompactedData]},
	KindUsageRecorded:        {ClassDecision, decodeAs[UsageRecordedData]},
	KindCheckpoint:           {ClassDecision, decodeAs[CheckpointData]},
	KindValuesErased:         {ClassDecision, decodeAs[ValuesErasedData]},

	KindInputMessage:    {ClassInput, decodeAs[InputMessageData]},
	KindInputSignal:     {ClassInput, decodeAs[InputSignalData]},
	KindInputCancel:     {ClassInput, decodeAs[InputCancelData]},
	KindInputTimer:      {ClassInput, decodeAs[InputTimerData]},
	KindInputAnswer:     {ClassInput, decodeAs[InputAnswerData]},
	KindInputChildEnded: {ClassInput, decodeAs[InputChildEndedData]},
	KindInputRefused:    {ClassInput, decodeAs[InputRefusedData]},
}

// portOps is PORT_OPS: each driven op and whether it is idempotent.
var portOps = map[string]map[string]bool{
	"inference": {"complete": false},
	"tools":     {"run": false, "list": true},
	"messaging": {"send": false},
	"access":    {"decide": true},
	"secrets":   {"resolve": true, "seal": true},
	"isolation": {"start": false, "deliver": true, "call": false, "stop": true},
}

// Idempotent says whether port.op is idempotent; ok is false when PORT_OPS
// has no such op.
func Idempotent(port, op string) (idempotent, ok bool) {
	idempotent, ok = portOps[port][op]
	return idempotent, ok
}

// DrivenPorts names the ports PORT_OPS holds, sorted.
func DrivenPorts() []string { return slices.Sorted(maps.Keys(portOps)) }

// IntentKind and OutcomeKind name a kernel op's events.
func IntentKind(port, op string) string  { return "intent." + port + "." + op }
func OutcomeKind(port, op string) string { return "outcome." + port + "." + op }

// Terminal reports whether kind ends a run.
func Terminal(kind string) bool {
	return kind == KindRunCompleted || kind == KindRunFailed || kind == KindRunCancelled
}

// KindOf is the one reading of the kind grammar.
type KindOf struct {
	Known  bool
	Module string // empty for a kernel kind
	Class  Class
	// Port and Op name a kernel intent's or outcome's op; Op is a module
	// intent's or outcome's op and Name a module decision's or input's
	// local name.
	Port, Op, Name string
}

var (
	moduleName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	localName  = regexp.MustCompile(`^[a-z][A-Za-z0-9_-]*$`)
)

// The class prefixes are reserved: no module takes their names.
var reservedModules = map[string]bool{"intent": true, "outcome": true, "input": true}

// Classify reads kind's class and, for a module kind, its module and name.
func Classify(kind string) KindOf {
	if !strings.Contains(kind, ":") {
		return classifyKernel(kind)
	}
	class, rest := ClassDecision, kind
	for _, prefix := range []Class{ClassIntent, ClassOutcome, ClassInput} {
		if r, ok := strings.CutPrefix(kind, string(prefix)+"."); ok {
			class, rest = prefix, r
			break
		}
	}
	module, name, _ := strings.Cut(rest, ":")
	if reservedModules[module] || !moduleName.MatchString(module) || !localName.MatchString(name) {
		return KindOf{}
	}
	k := KindOf{Known: true, Module: module, Class: class}
	if class == ClassIntent || class == ClassOutcome {
		k.Op = name
	} else {
		k.Name = name
	}
	return k
}

func classifyKernel(kind string) KindOf {
	if k, ok := kernel[kind]; ok {
		return KindOf{Known: true, Class: k.class}
	}
	for _, class := range []Class{ClassIntent, ClassOutcome} {
		rest, ok := strings.CutPrefix(kind, string(class)+".")
		if !ok {
			continue
		}
		port, op, _ := strings.Cut(rest, ".")
		if _, ok := Idempotent(port, op); ok {
			return KindOf{Known: true, Class: class, Port: port, Op: op}
		}
	}
	return KindOf{}
}

// AwaitsInput says whether a signal name is spelled as a module input's
// kind, which a step awaiting that input would take for the input itself.
func AwaitsInput(signalName string) bool {
	k := Classify(signalName)
	return k.Known && k.Module != "" && k.Class == ClassInput
}
