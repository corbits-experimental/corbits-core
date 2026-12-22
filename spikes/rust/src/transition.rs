//! `validateTransition(state, event)`: which event may follow which state
//! (§6). The rules are checked in the table's order, and an event is
//! refused by the first it breaks.

use std::fmt;

use crate::event::decision::{
    Decision, MessageSent, SignalWait, StepAttemptScheduled, StepBy, StepStarted, ValueRef,
};
use crate::event::kind::awaits_input;
use crate::event::{Answer, Call, Class, Event, Failure, Input, Intent, Issued, Outcome, Payload};
use crate::state::views::{SidecarStatus, StepPhase};
use crate::state::RunState;

/// Declares the transition rules as §6's table lists them: a `Rule` per row,
/// with its id and the code an event that breaks it is refused with.
///
/// ```text
/// rules! {
///     SeqFollowsHead = "seq-follows-head" => "sequence",
/// }
/// ```
///
/// expands to `pub enum Rule { SeqFollowsHead }` with
/// `Rule::SeqFollowsHead.id() == "seq-follows-head"` and
/// `Rule::SeqFollowsHead.code() == "sequence"`.
macro_rules! rules {
    ($($rule:ident = $id:literal => $code:literal,)+) => {
        /// A rule of §6's table.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Rule {
            $($rule,)+
        }

        impl Rule {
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
    };
}

rules! {
    SeqFollowsHead = "seq-follows-head" => "sequence",
    RunStartedFirst = "run-started-first" => "phase",
    RunStartedOnce = "run-started-once" => "phase",
    SameRun = "same-run" => "run-id",
    EndedRecordsOnly = "ended-records-only" => "terminal-phase",
    UnservedCodes = "unserved-codes" => "phase",
    ResolvedSecond = "resolved-second" => "phase",
    ResolvedNamesDirector = "resolved-names-director" => "director",
    ResolvedChangesHash = "resolved-changes-hash" => "director",
    DecisionCaused = "decision-caused" => "causation",
    KnownKind = "known-kind" => "unknown-kind",
    ModuleDeclared = "module-declared" => "undeclared-module",
    ErasedBefore = "erased-before" => "erasure",
    IntentIdUnused = "intent-id-unused" => "duplicate-intent",
    OutcomeInFlight = "outcome-in-flight" => "unknown-intent",
    OutcomeSameOp = "outcome-same-op" => "unknown-intent",
    OutcomeCausedByIntent = "outcome-caused-by-intent" => "causation",
    InputIdUnused = "input-id-unused" => "duplicate-input",
    InputIdPartition = "input-id-partition" => "input-id",
    SignalNameFree = "signal-name-free" => "signal-name",
    TimerInputId = "timer-input-id" => "timer",
    TimerHeldUnfired = "timer-held-unfired" => "timer",
    CancelStopsNewWork = "cancel-stops-new-work" => "phase",
    CancelRequested = "cancel-requested" => "phase",
    StartFirstAttempt = "start-first-attempt" => "attempt",
    StartFromPending = "start-from-pending" => "step-already-started",
    StartScheduledAttempt = "start-scheduled-attempt" => "attempt",
    SettleKnownStep = "settle-known-step" => "unknown-step",
    SettleRunning = "settle-running" => "step-phase",
    SettleAttempt = "settle-attempt" => "attempt",
    TakenInputHeld = "taken-input-held" => "unknown-input",
    TakenInputFree = "taken-input-free" => "input-taken",
    RetryKnownStep = "retry-known-step" => "unknown-step",
    RetryUnsettledOrFailed = "retry-unsettled-or-failed" => "step-phase",
    RetryLaterAttempt = "retry-later-attempt" => "attempt",
    RetryTimerSet = "retry-timer-set" => "timer",
    SkipUnseen = "skip-unseen" => "step-phase",
    SkipBySettled = "skip-by-settled" => "step-phase",
    StopLiveStep = "stop-live-step" => "step-phase",
    StopBySettled = "stop-by-settled" => "step-phase",
    TimerSetUnspent = "timer-set-unspent" => "timer",
    TimerClearSet = "timer-clear-set" => "timer",
    SignalStepKnown = "signal-step-known" => "unknown-step",
    AbandonMatchesAwait = "abandon-matches-await" => "signal",
    GateOpenedOnce = "gate-opened-once" => "duplicate-gate",
    GateOpen = "gate-open" => "unknown-gate",
    ChildNew = "child-new" => "child-already-spawned",
    ChildKnown = "child-known" => "unknown-child",
    ChildEndsOnce = "child-ends-once" => "child-ended",
    CompactionBehind = "compaction-behind" => "compaction",
    MessageReceiver = "message-receiver" => "message-receiver",
    MessageIdFree = "message-id-free" => "message-id",
}

/// Why an event may not follow a state: the rule it breaks, and how.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct Refusal {
    pub rule: Rule,
    pub message: String,
}

impl Refusal {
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

type Verdict = Result<(), Refusal>;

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

/// The input id `input.timer` fires a timer under (§3.6).
pub fn timer_input_id(timer_id: &str) -> String {
    format!("_timer-{timer_id}")
}

pub fn validate_transition(state: &RunState, event: &Event) -> Verdict {
    let kind = event.payload.kind();
    ensure!(
        event.seq == state.head + 1,
        SeqFollowsHead,
        "seq {} does not follow head {}",
        event.seq,
        state.head
    );
    let started = matches!(event.payload, Payload::Decision(Decision::RunStarted(_)));
    if state.head == 0 {
        ensure!(started, RunStartedFirst, "{kind} before run.started");
        return Ok(());
    }
    ensure!(!started, RunStartedOnce, "run.started after the run began");
    ensure!(
        state.status.run_id.as_ref() == Some(&event.run_id),
        SameRun,
        "event for run {} in another run's log",
        event.run_id
    );
    ensure!(
        !state.is_terminal() || records_the_end(state, &event.payload),
        EndedRecordsOnly,
        "{kind} after run {}",
        state.status.status.as_str()
    );
    unserved(state, event)?;
    resolved(state, event)?;
    module_declared(state, &event.payload)?;
    erased_before(state, &event.payload)?;
    match &event.payload {
        Payload::Intent(intent) => intent_id_unused(state, intent)?,
        Payload::Outcome(outcome) => answers_in_flight(state, event, outcome)?,
        Payload::Input(input) => input_taken(state, input)?,
        Payload::ModuleInput(input) => {
            input_id_unused(state, &input.input_id)?;
            let problem = input_id_problem(&kind, Some(input.module.as_str()), &input.input_id);
            if let Some(problem) = problem {
                refuse!(InputIdPartition, "{problem}");
            }
        }
        Payload::Decision(_) | Payload::ModuleDecision(_) => {}
    }
    cancellation(state, &event.payload)?;
    match &event.payload {
        Payload::Decision(decision) => decision_follows(state, event, decision),
        Payload::Input(Input::Answer(answer)) => gate_open(state, &answer.gate_id),
        Payload::Input(Input::ChildEnded(ended)) => {
            child_known(state, &ended.child_run_id)?;
            let ended_before = (state.children.get(&ended.child_run_id))
                .is_some_and(|child| child.status.is_some());
            ensure!(
                !ended_before,
                ChildEndsOnce,
                "child {} has ended",
                ended.child_run_id
            );
            Ok(())
        }
        _ => Ok(()),
    }
}

/// After the end the log records what was already under way: outcomes,
/// refused inputs, erasures, and the stop of each sidecar still live (§3.1,
/// §3.5, §3.7).
fn records_the_end(state: &RunState, payload: &Payload) -> bool {
    match payload {
        Payload::Outcome(_)
        | Payload::Input(Input::Refused(_))
        | Payload::Decision(Decision::ValuesErased(_)) => true,
        Payload::Intent(Intent {
            call: Call::Kernel(Issued::IsolationStop(stop)),
            ..
        }) => state
            .isolation
            .iter()
            .any(|s| s.sidecar_id == stop.sidecar_id && s.status == SidecarStatus::Live),
        _ => false,
    }
}

/// The node's two failures of a run no executor served say whether anything
/// ran (§3.1): `schedule-to-start-exceeded` only on a log of `run.started`
/// alone, `unserved-after-start` never there.
fn unserved(state: &RunState, event: &Event) -> Verdict {
    let Payload::Decision(Decision::RunFailed(failed)) = &event.payload else {
        return Ok(());
    };
    let at_start = state.head == 1;
    match failed.error.code.as_deref() {
        Some("schedule-to-start-exceeded") if !at_start => refuse!(
            UnservedCodes,
            "run.failed schedule-to-start-exceeded at seq {}: an executor appended after run.started, so the run fails unserved-after-start",
            event.seq
        ),
        Some("unserved-after-start") if at_start => refuse!(
            UnservedCodes,
            "run.failed unserved-after-start at seq 2: nothing ran, so the run fails schedule-to-start-exceeded"
        ),
        _ => Ok(()),
    }
}

/// `director.resolved` comes right after `run.started`, and again only to
/// record a changed director; every decision names its cause.
fn resolved(state: &RunState, event: &Event) -> Verdict {
    let kind = event.payload.kind();
    let resolution = match &event.payload {
        Payload::Decision(Decision::DirectorResolved(resolved)) => Some(resolved),
        _ => None,
    };
    // A run no executor took in time is ended by the node before any
    // director is resolved (§3.1): failed, or cancelled after the
    // `input.cancel` it records.
    let deadline = matches!(
        &event.payload,
        Payload::Decision(Decision::RunFailed(failed))
            if failed.error.code.as_deref() == Some("schedule-to-start-exceeded")
    ) || matches!(&event.payload, Payload::Input(Input::Cancel(_)));
    ensure!(
        state.head != 1 || resolution.is_some() || deadline,
        ResolvedSecond,
        "{kind} before director.resolved"
    );
    if let Some(resolved) = resolution {
        ensure!(
            state.status.director_ref.as_deref() == Some(&*resolved.director_ref),
            ResolvedNamesDirector,
            "director.resolved names {}, not the run's director",
            resolved.director_ref
        );
        ensure!(
            state.status.director_hash.as_ref() != Some(&resolved.director_hash),
            ResolvedChangesHash,
            "director.resolved repeats the current hash"
        );
    }
    // The node's values.erased is recorded, not decided, and takes no cause.
    let recorded = matches!(&event.payload, Payload::Decision(Decision::ValuesErased(_)));
    ensure!(
        event.payload.class() != Class::Decision || recorded || event.causation_id.is_some(),
        DecisionCaused,
        "{kind} names no cause"
    );
    Ok(())
}

/// An erasure names values already in the log; whether each is a value
/// position of its event, or a blob the log lists as bytes, is the node's
/// to judge, which reads the log.
fn erased_before(state: &RunState, payload: &Payload) -> Verdict {
    let Payload::Decision(Decision::ValuesErased(erased)) = payload else {
        return Ok(());
    };
    let ahead = (erased.values.iter().flatten())
        .filter_map(|value| match value {
            ValueRef::Position(position) => Some(position),
            ValueRef::Bytes(_) => None,
        })
        .find(|value| value.seq.get() > state.head);
    if let Some(value) = ahead {
        refuse!(
            ErasedBefore,
            "values.erased names seq {}, past head {}",
            value.seq,
            state.head
        );
    }
    Ok(())
}

/// A module's kind is legal only while the latest `director.resolved`
/// declares the module (§3.8).
fn module_declared(state: &RunState, payload: &Payload) -> Verdict {
    let module = match payload {
        Payload::ModuleDecision(decision) => &decision.module,
        Payload::ModuleInput(input) => &input.module,
        Payload::Intent(Intent {
            call: Call::Module { module, .. },
            ..
        })
        | Payload::Outcome(Outcome {
            answer: Answer::Module { module, .. },
            ..
        }) => module,
        _ => return Ok(()),
    };
    let declared =
        (state.status.modules.iter().flatten()).any(|m| m.name.as_str() == module.as_str());
    ensure!(
        declared,
        ModuleDeclared,
        "{}: the run's director declares no module {module}",
        payload.kind()
    );
    Ok(())
}

fn intent_id_unused(state: &RunState, intent: &Intent) -> Verdict {
    ensure!(
        !state.intent_ids.has(&intent.intent_id),
        IntentIdUnused,
        "intent {} is already in the log",
        intent.intent_id
    );
    Ok(())
}

fn answers_in_flight(state: &RunState, event: &Event, outcome: &Outcome) -> Verdict {
    let Some((intent_event, intent)) = state.in_flight_intent(&outcome.intent_id) else {
        refuse!(OutcomeInFlight, "no intent {} in flight", outcome.intent_id);
    };
    ensure!(
        intent.call.name() == outcome.op,
        OutcomeSameOp,
        "outcome.{} answers {}",
        outcome.op,
        intent_event.payload.kind()
    );
    ensure!(
        event.causation_id.as_ref() == Some(&intent_event.id),
        OutcomeCausedByIntent,
        "outcome must be caused by event {}",
        intent_event.id
    );
    Ok(())
}

fn input_id_unused(state: &RunState, input_id: &str) -> Verdict {
    ensure!(
        !state.input_ids.has(input_id),
        InputIdUnused,
        "input {input_id} already appended"
    );
    Ok(())
}

/// Input ids are partitioned (§3.6), so no input can spend an id another
/// input owns: a module's are `<module>:<id>`, a kernel input's hold no
/// colon, and only a timer's begins `_timer-`.
pub fn input_id_problem(kind: &str, module: Option<&str>, input_id: &str) -> Option<String> {
    if let Some(module) = module {
        let id = input_id.strip_prefix(module);
        let id = id.and_then(|rest| rest.strip_prefix(':'));
        return id
            .is_none_or(str::is_empty)
            .then(|| format!("{kind} must have an input id that begins {module}:"));
    }
    if input_id.contains(':') {
        return Some(format!(
            "{kind} has input id {input_id}: a colon belongs to a module's ids"
        ));
    }
    (kind != "input.timer" && input_id.starts_with("_timer-"))
        .then(|| format!("{kind} has input id {input_id}, which belongs to a timer"))
}

fn input_taken(state: &RunState, input: &Input) -> Verdict {
    if let Input::Refused(_) = input {
        return Ok(());
    }
    let (kind, input_id) = (input.kind(), input.input_id());
    input_id_unused(state, input_id)?;
    if let Some(problem) = input_id_problem(kind, None, input_id) {
        refuse!(InputIdPartition, "{problem}");
    }
    if let Input::Signal(signal) = input {
        ensure!(
            !awaits_input(&signal.signal_name),
            SignalNameFree,
            "input.signal named {}: that name is a module input's kind",
            signal.signal_name
        );
    }
    if let Input::Timer(timer) = input {
        let owned = timer_input_id(&timer.timer_id);
        ensure!(
            **input_id == owned,
            TimerInputId,
            "input.timer must have input id {owned}"
        );
        ensure!(
            state.timer(&timer.timer_id).is_some_and(|t| !t.fired),
            TimerHeldUnfired,
            "input.timer: timer {} is not set or has fired",
            timer.timer_id
        );
    }
    Ok(())
}

/// Once a cancel is asked for the run may only end cancelled, and nothing
/// new is started or asked of a port.
fn cancellation(state: &RunState, payload: &Payload) -> Verdict {
    let asked = state.status.cancel_requested.is_some();
    let new_work = match payload {
        Payload::Intent(_) => !state.is_terminal(),
        Payload::Decision(decision) => matches!(
            decision,
            Decision::RunCompleted(_)
                | Decision::RunFailed(_)
                | Decision::StepStarted(_)
                | Decision::StepSkipped(_)
                | Decision::ChildSpawned(_)
                | Decision::CancelPropagated(StepBy { by: Some(_), .. })
        ),
        _ => false,
    };
    ensure!(
        !(new_work && asked),
        CancelStopsNewWork,
        "{} after cancellation was requested",
        payload.kind()
    );
    let needs_cancel = matches!(
        payload,
        Payload::Decision(
            Decision::RunCancelled(_) | Decision::CancelPropagated(StepBy { by: None, .. })
        )
    );
    ensure!(
        !needs_cancel || asked,
        CancelRequested,
        "{} without a cancellation request",
        payload.kind()
    );
    Ok(())
}

fn decision_follows(state: &RunState, event: &Event, decision: &Decision) -> Verdict {
    match decision {
        Decision::StepStarted(started) => start_follows(state, started),
        Decision::StepCompleted(completed) => {
            settles(
                state,
                decision.kind(),
                &completed.step_id,
                completed.attempt.get(),
            )?;
            match &completed.input_id {
                Some(input_id) => taken(state, &completed.step_id, input_id),
                None => Ok(()),
            }
        }
        Decision::StepFailed(failed) => settles(
            state,
            decision.kind(),
            &failed.step_id,
            failed.attempt.get(),
        ),
        Decision::StepAttemptScheduled(scheduled) => retry_follows(state, scheduled),
        Decision::StepSkipped(skipped) => skip_follows(state, skipped),
        Decision::CancelPropagated(stopped) => stop_follows(state, stopped),
        Decision::TimerSet(set) => {
            ensure!(
                !state.input_ids.has(&timer_input_id(&set.timer_id)),
                TimerSetUnspent,
                "timer {} has already fired",
                set.timer_id
            );
            Ok(())
        }
        Decision::TimerCleared(cleared) => {
            ensure!(
                state.timer(&cleared.timer_id).is_some(),
                TimerClearSet,
                "timer {} is not set",
                cleared.timer_id
            );
            Ok(())
        }
        Decision::SignalAwaited(wait) => signal_follows(state, wait, false),
        Decision::SignalAbandoned(wait) => signal_follows(state, wait, true),
        Decision::GateOpened(gate) => {
            ensure!(
                !state.gate_is_open(&gate.gate_id),
                GateOpenedOnce,
                "gate {} is already open",
                gate.gate_id
            );
            Ok(())
        }
        Decision::GateCleared(gate) => gate_open(state, &gate.gate_id),
        Decision::ChildSpawned(child) => {
            ensure!(
                !state.children.contains_key(&child.child_run_id),
                ChildNew,
                "child {} already spawned",
                child.child_run_id
            );
            Ok(())
        }
        Decision::ChildCancelRequested(child) => child_known(state, &child.child_run_id),
        Decision::TurnCompacted(compacted) => {
            let (from, to) = (compacted.from_seq.get(), compacted.to_seq.get());
            ensure!(
                from <= to && to < event.seq,
                CompactionBehind,
                "range [{from}, {to}] is not behind seq {}",
                event.seq
            );
            Ok(())
        }
        Decision::MessageSent(sent) => message_follows(state, sent),
        Decision::RunStarted(_)
        | Decision::DirectorResolved(_)
        | Decision::RunCompleted(_)
        | Decision::RunFailed(_)
        | Decision::RunCancelled(_)
        | Decision::TurnAppended(_)
        | Decision::UsageRecorded(_)
        | Decision::Checkpoint(_)
        | Decision::ValuesErased(_) => Ok(()),
    }
}

/// A message goes to the run's parent, when it has one, or to a child that
/// has not ended, under an id of its own that no input of its receiver's
/// node or modules could hold.
fn message_follows(state: &RunState, sent: &MessageSent) -> Verdict {
    let (to, id) = (&sent.to, &sent.message_id);
    let reaches = if **to == *"parent" {
        state.parent_run_id().is_some()
    } else {
        (state.children.get(to)).is_some_and(|child| child.status.is_none())
    };
    ensure!(
        reaches,
        MessageReceiver,
        "message.sent to {to}, which is no parent of the run and no child still running"
    );
    ensure!(
        !state.messages.iter().any(|m| m.message_id == *id),
        MessageIdFree,
        "message {id} is already sent"
    );
    ensure!(
        !id.starts_with('_') && !id.contains(':'),
        MessageIdFree,
        "message id {id}: an id beginning _ or holding a colon is another's"
    );
    Ok(())
}

/// A step the log does not hold starts at attempt 1; a retry re-enters
/// through `step.attemptScheduled` and its timer, at the attempt scheduled.
fn start_follows(state: &RunState, started: &StepStarted) -> Verdict {
    let (step_id, attempt) = (&started.step_id, started.attempt.get());
    let Some(step) = state.steps.get(step_id) else {
        ensure!(
            attempt == 1,
            StartFirstAttempt,
            "step {step_id} has not started: its first attempt is 1"
        );
        return Ok(());
    };
    ensure!(
        step.phase == StepPhase::Pending,
        StartFromPending,
        "step {step_id} is {}",
        step.phase.as_str()
    );
    ensure!(
        attempt == step.attempt,
        StartScheduledAttempt,
        "step {step_id} is scheduled for attempt {}",
        step.attempt
    );
    Ok(())
}

fn settles(state: &RunState, kind: &str, step_id: &str, attempt: u64) -> Verdict {
    let Some(step) = state.steps.get(step_id) else {
        refuse!(SettleKnownStep, "unknown step {step_id}");
    };
    ensure!(
        step.phase == StepPhase::Running,
        SettleRunning,
        "{kind} for step in phase {}",
        step.phase.as_str()
    );
    ensure!(
        attempt == step.attempt,
        SettleAttempt,
        "step {step_id} is on attempt {}",
        step.attempt
    );
    Ok(())
}

/// A step takes an input the log holds, and that no other step took.
fn taken(state: &RunState, step_id: &str, input_id: &str) -> Verdict {
    ensure!(
        state.input_ids.has(input_id),
        TakenInputHeld,
        "step {step_id} took no input {input_id}"
    );
    let other = (state.steps.values()).find(|s| s.input_id.as_deref() == Some(input_id));
    if let Some(other) = other {
        refuse!(
            TakenInputFree,
            "input {input_id} was taken by step {}",
            other.step_id
        );
    }
    Ok(())
}

/// Only a failure is retried: a step completed, routed or stopped stays so.
fn retry_follows(state: &RunState, scheduled: &StepAttemptScheduled) -> Verdict {
    let step_id = &scheduled.step_id;
    let Some(step) = state.steps.get(step_id) else {
        refuse!(RetryKnownStep, "unknown step {step_id}");
    };
    ensure!(
        !step.phase.is_settled() || step.phase == StepPhase::Failed,
        RetryUnsettledOrFailed,
        "cannot retry step {step_id} from {}",
        step.phase.as_str()
    );
    ensure!(
        scheduled.next_attempt.get() > step.attempt,
        RetryLaterAttempt,
        "attempt {} does not follow {}",
        scheduled.next_attempt,
        step.attempt
    );
    ensure!(
        state.timer(&scheduled.timer_id).is_some_and(|t| !t.fired),
        RetryTimerSet,
        "timer {} is not set or has fired",
        scheduled.timer_id
    );
    Ok(())
}

/// Only a step the log holds nothing of is skipped, `by` a step that
/// settled and left it nothing to run on.
fn skip_follows(state: &RunState, StepBy { step_id, by }: &StepBy) -> Verdict {
    if let Some(step) = state.steps.get(step_id) {
        refuse!(
            SkipUnseen,
            "cannot skip step {step_id}: it is {}",
            step.phase.as_str()
        );
    }
    let Some(by) = by else { return Ok(()) };
    let phase = state.step_phase(by);
    let settled = matches!(
        phase,
        Some(StepPhase::Skipped | StepPhase::Routed | StepPhase::Completed | StepPhase::Failed)
    );
    ensure!(
        settled,
        SkipBySettled,
        "step {step_id} is skipped by {by}, which is {}",
        phase_name(phase)
    );
    Ok(())
}

/// A step stopped has not settled; one stopped `by` another lost a race to
/// it, so the other has settled.
fn stop_follows(state: &RunState, StepBy { step_id, by }: &StepBy) -> Verdict {
    let phase = state.step_phase(step_id);
    ensure!(
        phase.is_some_and(|p| !p.is_settled()),
        StopLiveStep,
        "cannot stop step {step_id}: it is {}",
        phase_name(phase)
    );
    let Some(by) = by else { return Ok(()) };
    let phase = state.step_phase(by);
    ensure!(
        matches!(phase, Some(StepPhase::Completed | StepPhase::Failed)),
        StopBySettled,
        "step {step_id} is stopped by {by}, which is {}",
        phase_name(phase)
    );
    Ok(())
}

/// A wait names a step the log holds. A signal may win the race with its
/// abandonment, so abandoning no await is fine; abandoning another await
/// than the one the step holds is not.
fn signal_follows(state: &RunState, wait: &SignalWait, abandoned: bool) -> Verdict {
    let Some(step_id) = &wait.step_id else {
        return Ok(());
    };
    ensure!(
        state.steps.contains_key(step_id),
        SignalStepKnown,
        "unknown step {step_id}"
    );
    let awaits = &state.signals.awaited;
    let mistargeted =
        abandoned && !awaits.contains(wait) && awaits.iter().any(|w| w.step_id == wait.step_id);
    ensure!(
        !mistargeted,
        AbandonMatchesAwait,
        "signal.abandoned does not match step {step_id}'s await"
    );
    Ok(())
}

fn phase_name(phase: Option<StepPhase>) -> &'static str {
    phase.map_or("not in the log", StepPhase::as_str)
}

fn gate_open(state: &RunState, gate_id: &str) -> Verdict {
    ensure!(
        state.gate_is_open(gate_id),
        GateOpen,
        "gate {gate_id} is not open"
    );
    Ok(())
}

fn child_known(state: &RunState, child_run_id: &str) -> Verdict {
    ensure!(
        state.children.contains_key(child_run_id),
        ChildKnown,
        "unknown child {child_run_id}"
    );
    Ok(())
}
