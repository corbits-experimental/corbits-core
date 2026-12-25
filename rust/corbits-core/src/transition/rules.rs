//! The table of the rules, and what a refusal by one of them says.

use std::fmt;
use std::str::FromStr;

use crate::event::Failure;

/// Declares the transition rules as §6's table lists them: a `Rule` per row,
/// with what it asks, its id and the code an event that breaks it is refused
/// with.
///
/// ```text
/// rules! {
///     /// `seq` is the head plus one.
///     SeqFollowsHead = "seq-follows-head" => "sequence",
/// }
/// ```
///
/// expands to `pub enum Rule { SeqFollowsHead }` with
/// `Rule::SeqFollowsHead.id() == "seq-follows-head"` and
/// `Rule::SeqFollowsHead.code() == "sequence"`.
macro_rules! rules {
    ($($(#[$doc:meta])* $rule:ident = $id:literal => $code:literal,)+) => {
        /// A rule of §6's table.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        #[non_exhaustive]
        pub enum Rule {
            $($(#[$doc])* $rule,)+
        }

        impl Rule {
            /// Every rule, in the table's order.
            pub const ALL: &'static [Rule] = &[$(Rule::$rule),+];

            /// The rule's id in §6's table, as the fixtures name it.
            pub fn id(self) -> &'static str {
                match self {
                    $(Rule::$rule => $id,)+
                }
            }

            /// The code of the Failure an event breaking the rule is refused with.
            pub fn code(self) -> &'static str {
                match self {
                    $(Rule::$rule => $code,)+
                }
            }
        }

        impl FromStr for Rule {
            type Err = UnknownRule;

            /// The rule of an id, as `Failure::rule` carries it.
            fn from_str(id: &str) -> Result<Self, UnknownRule> {
                match id {
                    $($id => Ok(Rule::$rule),)+
                    _ => Err(UnknownRule(id.into())),
                }
            }
        }
    };
}

rules! {
    /// `seq` is the head plus one. Judges every event.
    SeqFollowsHead = "seq-follows-head" => "sequence",
    /// The event at seq 1 is `run.started`. Judges every event.
    RunStartedFirst = "run-started-first" => "phase",
    /// Only at seq 1. Judges `run.started`.
    RunStartedOnce = "run-started-once" => "phase",
    /// `runId` is the run's, as `run.started` named it. Judges every event.
    SameRun = "same-run" => "run-id",
    /// After a terminal event only outcomes, `input.refused`, `values.erased`
    /// and an `intent.isolation.stop` of a sidecar the `isolation` view holds
    /// `live`. Judges every event.
    EndedRecordsOnly = "ended-records-only" => "terminal-phase",
    /// `schedule-to-start-exceeded` only at seq 2, where the log is
    /// `run.started` alone; `unserved-after-start` never at seq 2 (§3.1).
    /// Judges `run.failed`.
    UnservedCodes = "unserved-codes" => "phase",
    /// The event at seq 2 is `director.resolved`, or the node's end of a start
    /// no executor took: `run.failed` `schedule-to-start-exceeded`, or the
    /// `input.cancel` it records (§3.1). Judges every event.
    ResolvedSecond = "resolved-second" => "phase",
    /// `directorRef` is `run.started`'s. Judges `director.resolved`.
    ResolvedNamesDirector = "resolved-names-director" => "director",
    /// `directorHash` differs from the status view's. Judges
    /// `director.resolved`.
    ResolvedChangesHash = "resolved-changes-hash" => "director",
    /// `causationId` is present (`run.started` and `values.erased` take none,
    /// §2.1). Judges decisions.
    DecisionCaused = "decision-caused" => "causation",
    /// The kind is the kernel's or spelled as a module's (§3.8). Judges every
    /// event.
    KnownKind = "known-kind" => "unknown-kind",
    /// The latest `director.resolved` declares the kind's module, but for the
    /// outcome of an intent in flight. Judges module
    /// kinds.
    ModuleDeclared = "module-declared" => "undeclared-module",
    /// Each of `values` names an event before it (§3.7). Judges
    /// `values.erased`.
    ErasedBefore = "erased-before" => "erasure",
    /// `intentId` is in no earlier intent of the run. Judges intents.
    IntentIdUnused = "intent-id-unused" => "duplicate-intent",
    /// `intentId` names an intent in flight. Judges outcomes.
    OutcomeInFlight = "outcome-in-flight" => "unknown-intent",
    /// That intent is of the outcome's port and op. Judges outcomes.
    OutcomeSameOp = "outcome-same-op" => "unknown-intent",
    /// `causationId` is that intent's event id. Judges outcomes.
    OutcomeCausedByIntent = "outcome-caused-by-intent" => "causation",
    /// `inputId` is in no earlier input of the run. Judges inputs but
    /// `input.refused`.
    InputIdUnused = "input-id-unused" => "duplicate-input",
    /// A module input's `inputId` begins `<module>:` and goes on; a kernel
    /// input's holds no colon, and only `input.timer`'s begins `_timer-`
    /// (§3.6). Judges inputs but `input.refused`.
    InputIdPartition = "input-id-partition" => "input-id",
    /// `signalName` is not spelled as a module input's kind. Judges
    /// `input.signal`.
    SignalNameFree = "signal-name-free" => "signal-name",
    /// `inputId` is `_timer-<timerId>`. Judges `input.timer`.
    TimerInputId = "timer-input-id" => "timer",
    /// The `timers` view holds the timer, unfired. Judges `input.timer`.
    TimerHeldUnfired = "timer-held-unfired" => "timer",
    /// No `input.cancel` came before (an intent after the end is judged by
    /// `ended-records-only` alone). Judges intents, `run.completed`,
    /// `run.failed`, `step.started`, `step.skipped`, `child.spawned`,
    /// `cancel.propagated` with `by`.
    CancelStopsNewWork = "cancel-stops-new-work" => "phase",
    /// An `input.cancel` came before. Judges `run.cancelled`,
    /// `cancel.propagated` without `by`.
    CancelRequested = "cancel-requested" => "phase",
    /// A step the `steps` view does not hold starts at attempt 1. Judges
    /// `step.started`.
    StartFirstAttempt = "start-first-attempt" => "attempt",
    /// A step the `steps` view holds is `pending`. Judges `step.started`.
    StartFromPending = "start-from-pending" => "step-already-started",
    /// A `pending` step starts at the attempt it was scheduled for. Judges
    /// `step.started`.
    StartScheduledAttempt = "start-scheduled-attempt" => "attempt",
    /// The `steps` view holds the step. Judges `step.completed`, `step.failed`.
    SettleKnownStep = "settle-known-step" => "unknown-step",
    /// The step is `running`. Judges `step.completed`, `step.failed`.
    SettleRunning = "settle-running" => "step-phase",
    /// `attempt` is the step's. Judges `step.completed`, `step.failed`.
    SettleAttempt = "settle-attempt" => "attempt",
    /// An `inputId` given names an input the log holds. Judges
    /// `step.completed`, `step.failed`.
    TakenInputHeld = "taken-input-held" => "unknown-input",
    /// No other step took that input. Judges `step.completed`, `step.failed`.
    TakenInputFree = "taken-input-free" => "input-taken",
    /// The `steps` view holds the step. Judges `step.attemptScheduled`.
    RetryKnownStep = "retry-known-step" => "unknown-step",
    /// The step has not settled, or failed. Judges `step.attemptScheduled`.
    RetryUnsettledOrFailed = "retry-unsettled-or-failed" => "step-phase",
    /// `nextAttempt` is greater than the step's attempt. Judges
    /// `step.attemptScheduled`.
    RetryLaterAttempt = "retry-later-attempt" => "attempt",
    /// The `timers` view holds `timerId`, unfired. Judges
    /// `step.attemptScheduled`.
    RetryTimerSet = "retry-timer-set" => "timer",
    /// The `steps` view does not hold the step. Judges `step.skipped`.
    SkipUnseen = "skip-unseen" => "step-phase",
    /// A `by` given is a step that is `skipped`, `routed`, `completed` or
    /// `failed`. Judges `step.skipped`.
    SkipBySettled = "skip-by-settled" => "step-phase",
    /// The `steps` view holds the step and it has not settled. Judges
    /// `cancel.propagated`.
    StopLiveStep = "stop-live-step" => "step-phase",
    /// A `by` given is a step that is `completed` or `failed`. Judges
    /// `cancel.propagated`.
    StopBySettled = "stop-by-settled" => "step-phase",
    /// The timer has not fired: `_timer-<timerId>` is in no earlier input.
    /// Judges `timer.set`.
    TimerSetUnspent = "timer-set-unspent" => "timer",
    /// The `timers` view holds the timer. Judges `timer.cleared`.
    TimerClearSet = "timer-clear-set" => "timer",
    /// A `stepId` given is one the `steps` view holds. Judges `signal.awaited`,
    /// `signal.abandoned`.
    SignalStepKnown = "signal-step-known" => "unknown-step",
    /// When the step has an await, one has the same `signalName` and
    /// `correlationId`. Judges `signal.abandoned`.
    AbandonMatchesAwait = "abandon-matches-await" => "signal",
    /// The `gates` view does not hold the gate. Judges `gate.opened`.
    GateOpenedOnce = "gate-opened-once" => "duplicate-gate",
    /// The `gates` view holds the gate. Judges `gate.cleared`, `input.answer`.
    GateOpen = "gate-open" => "unknown-gate",
    /// The `children` view does not hold the child. Judges `child.spawned`.
    ChildNew = "child-new" => "child-already-spawned",
    /// The `children` view holds the child. Judges `child.cancelRequested`,
    /// `input.childEnded`.
    ChildKnown = "child-known" => "unknown-child",
    /// The child has no status in the `children` view. Judges
    /// `input.childEnded`.
    ChildEndsOnce = "child-ends-once" => "child-ended",
    /// `to` is `parent` and the run's trigger names one, or a child the
    /// `children` view holds that has no status. Judges `message.sent`.
    MessageReceiver = "message-receiver" => "message-receiver",
    /// `messageId` is no earlier message's, does not begin `_` and holds no
    /// colon. Judges `message.sent`.
    MessageIdFree = "message-id-free" => "message-id",
    /// `fromSeq <= toSeq < seq`. Judges `turn.compacted`.
    CompactionBehind = "compaction-behind" => "compaction",
}

/// An id no rule here has: another version of the protocol may.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("no transition rule has the id {0:?}")]
pub struct UnknownRule(String);

/// Why an event may not follow a state: the rule it breaks, and how.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
#[non_exhaustive]
pub struct Refusal {
    /// The first rule broken, in the table's order.
    pub rule: Rule,
    /// How the event breaks it, for a person to read.
    pub message: String,
}

impl Refusal {
    /// The code of the rule broken: see [`Rule::code`].
    pub fn code(&self) -> &'static str {
        self.rule.code()
    }

    /// The failure an executor records for a command or input the log
    /// cannot take: `invalid-transition`, naming the rule.
    pub fn failure(&self) -> Failure {
        Failure {
            rule: Some(self.rule.id().into()),
            ..Failure::new("invalid-transition", self.message.clone())
        }
    }
}

impl fmt::Display for Rule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.id())
    }
}

pub(super) type Verdict = Result<(), Refusal>;

/// Returns the refusal by `$rule`, with a message formatted from the rest:
/// `refuse!(GateOpen, "gate {id} is not open")`.
macro_rules! refuse {
    ($rule:ident, $($message:tt)+) => {
        return Err(Refusal { rule: Rule::$rule, message: format!($($message)+) })
    };
}

/// Refuses by `$rule` unless `$holds`: `ensure!(open, GateOpen, "gate {id} is not open")`.
macro_rules! ensure {
    ($holds:expr, $rule:ident, $($message:tt)+) => {
        if !$holds {
            refuse!($rule, $($message)+);
        }
    };
}

pub(super) use {ensure, refuse};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_is_read_back_from_its_id() {
        for rule in Rule::ALL {
            assert_eq!(rule.id().parse(), Ok(*rule));
        }
        assert!("no-such-rule".parse::<Rule>().is_err());
    }
}
