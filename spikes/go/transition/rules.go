package transition

import (
	"fmt"

	"intx/event"
)

// Rule is a rule Validate checks: its id in the transition rules and the
// code an event that breaks it is refused with.
type Rule struct{ ID, Code string }

// The rules, in the order Validate checks them; an event is refused for
// the first it breaks.
var (
	SeqFollowsHead         = Rule{"seq-follows-head", "sequence"}
	RunStartedFirst        = Rule{"run-started-first", "phase"}
	RunStartedOnce         = Rule{"run-started-once", "phase"}
	SameRun                = Rule{"same-run", "run-id"}
	EndedRecordsOnly       = Rule{"ended-records-only", "terminal-phase"}
	UnservedCodes          = Rule{"unserved-codes", "phase"}
	ResolvedSecond         = Rule{"resolved-second", "phase"}
	ResolvedNamesDirector  = Rule{"resolved-names-director", "director"}
	ResolvedChangesHash    = Rule{"resolved-changes-hash", "director"}
	DecisionCaused         = Rule{"decision-caused", "causation"}
	KnownKind              = Rule{"known-kind", "unknown-kind"}
	ModuleDeclared         = Rule{"module-declared", "undeclared-module"}
	ErasedBefore           = Rule{"erased-before", "erasure"}
	IntentIDUnused         = Rule{"intent-id-unused", "duplicate-intent"}
	OutcomeInFlight        = Rule{"outcome-in-flight", "unknown-intent"}
	OutcomeSameOp          = Rule{"outcome-same-op", "unknown-intent"}
	OutcomeCausedByIntent  = Rule{"outcome-caused-by-intent", "causation"}
	InputIDUnused          = Rule{"input-id-unused", "duplicate-input"}
	InputIDPartition       = Rule{"input-id-partition", "input-id"}
	SignalNameFree         = Rule{"signal-name-free", "signal-name"}
	TimerInputID           = Rule{"timer-input-id", "timer"}
	TimerHeldUnfired       = Rule{"timer-held-unfired", "timer"}
	CancelStopsNewWork     = Rule{"cancel-stops-new-work", "phase"}
	CancelRequested        = Rule{"cancel-requested", "phase"}
	StartFirstAttempt      = Rule{"start-first-attempt", "attempt"}
	StartFromPending       = Rule{"start-from-pending", "step-already-started"}
	StartScheduledAttempt  = Rule{"start-scheduled-attempt", "attempt"}
	SettleKnownStep        = Rule{"settle-known-step", "unknown-step"}
	SettleRunning          = Rule{"settle-running", "step-phase"}
	SettleAttempt          = Rule{"settle-attempt", "attempt"}
	TakenInputHeld         = Rule{"taken-input-held", "unknown-input"}
	TakenInputFree         = Rule{"taken-input-free", "input-taken"}
	RetryKnownStep         = Rule{"retry-known-step", "unknown-step"}
	RetryUnsettledOrFailed = Rule{"retry-unsettled-or-failed", "step-phase"}
	RetryLaterAttempt      = Rule{"retry-later-attempt", "attempt"}
	RetryTimerSet          = Rule{"retry-timer-set", "timer"}
	SkipUnseen             = Rule{"skip-unseen", "step-phase"}
	SkipBySettled          = Rule{"skip-by-settled", "step-phase"}
	StopLiveStep           = Rule{"stop-live-step", "step-phase"}
	StopBySettled          = Rule{"stop-by-settled", "step-phase"}
	TimerSetUnspent        = Rule{"timer-set-unspent", "timer"}
	TimerClearSet          = Rule{"timer-clear-set", "timer"}
	SignalStepKnown        = Rule{"signal-step-known", "unknown-step"}
	AbandonMatchesAwait    = Rule{"abandon-matches-await", "signal"}
	GateOpenedOnce         = Rule{"gate-opened-once", "duplicate-gate"}
	GateOpen               = Rule{"gate-open", "unknown-gate"}
	ChildNew               = Rule{"child-new", "child-already-spawned"}
	ChildKnown             = Rule{"child-known", "unknown-child"}
	ChildEndsOnce          = Rule{"child-ends-once", "child-ended"}
	MessageReceiver        = Rule{"message-receiver", "message-receiver"}
	MessageIDFree          = Rule{"message-id-free", "message-id"}
	CompactionBehind       = Rule{"compaction-behind", "compaction"}
)

// Refusal is Validate's answer to an event that breaks a rule.
type Refusal struct {
	Rule    Rule
	Message string
}

func (r *Refusal) Error() string { return r.Rule.Code + ": " + r.Message }

// Failure is the refusal as validateTransition answers it.
func (r *Refusal) Failure() event.Failure {
	return event.Failure{Code: r.Rule.Code, Rule: r.Rule.ID, Message: r.Message}
}

func refuse(rule Rule, format string, args ...any) error {
	return &Refusal{Rule: rule, Message: fmt.Sprintf(format, args...)}
}
