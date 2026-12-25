//! The rules of steps: what may start, settle, wait or stop.

use super::rules::{ensure, refuse, Refusal, Rule, Verdict};
use crate::event::decision::{StepAttemptScheduled, StepBy, StepStarted};
use crate::state::{RunState, StepPhase};

/// A step the log does not hold starts at attempt 1; a retry re-enters
/// through `step.attemptScheduled` and its timer, at the attempt scheduled.
pub(super) fn start_follows(state: &RunState, started: &StepStarted) -> Verdict {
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

pub(super) fn settles(state: &RunState, kind: &str, step_id: &str, attempt: u64) -> Verdict {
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
pub(super) fn taken(state: &RunState, step_id: &str, input_id: &str) -> Verdict {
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
pub(super) fn retry_follows(state: &RunState, scheduled: &StepAttemptScheduled) -> Verdict {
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
pub(super) fn skip_follows(state: &RunState, StepBy { step_id, by }: &StepBy) -> Verdict {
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
pub(super) fn stop_follows(state: &RunState, StepBy { step_id, by }: &StepBy) -> Verdict {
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

fn phase_name(phase: Option<StepPhase>) -> &'static str {
    phase.map_or("not in the log", StepPhase::as_str)
}
