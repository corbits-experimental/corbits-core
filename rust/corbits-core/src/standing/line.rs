//! One event of a log as a line for a person.

use std::fmt;

use super::{called, WaitsFor};
use crate::event::{Answer, Decision, Event, Input, Outcome, Payload};
use crate::parked_words::misfit_at;

/// `, attempt 2`, or nothing for the first.
fn nth(attempt: u64) -> String {
    match attempt {
        1 => String::new(),
        nth => format!(", attempt {nth}"),
    }
}

/// One line for a person: `14 step.failed charge, attempt 2: card declined`.
/// What it says of a kind may grow; read [`payload`](crate::event::NewEvent)
/// for what a program needs.
impl fmt::Display for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.seq, self.payload.kind())?;
        match &self.payload {
            Payload::Decision(decision) => decided(decision, f),
            Payload::Intent(intent) => {
                write!(f, " {}", intent.intent_id)?;
                match called(&intent.call) {
                    // The kind names it already.
                    WaitsFor::Op(_) => Ok(()),
                    called => write!(f, ", {called}"),
                }
            }
            Payload::Outcome(Outcome { intent_id, answer }) => {
                write!(f, " {intent_id}")?;
                let failure = match answer {
                    Answer::Kernel(answer) => answer.result().failure(),
                    Answer::Module { result, .. } => result.failure(),
                };
                failure.map_or(Ok(()), |why| write!(f, ": {why}"))
            }
            Payload::Input(input) => taken(input, f),
            Payload::ModuleDecision(_) | Payload::ModuleInput(_) => Ok(()),
        }
    }
}

fn decided(decision: &Decision, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match decision {
        Decision::RunStarted(run) => write!(f, " {}", run.director_ref),
        Decision::DirectorResolved(to) => write!(f, " {}", to.director_ref),
        Decision::RunFailed(run) => write!(f, ": {}", run.error),
        Decision::StepStarted(step) => write!(f, " {}{}", step.step_id, nth(step.attempt.get())),
        Decision::StepCompleted(step) => write!(f, " {}{}", step.step_id, nth(step.attempt.get())),
        Decision::StepFailed(step) => {
            let attempt = nth(step.attempt.get());
            write!(f, " {}{attempt}: {}", step.step_id, step.error)
        }
        Decision::StepAttemptScheduled(step) => {
            let attempt = nth(step.next_attempt.get());
            write!(
                f,
                " {}{attempt}: at {}",
                step.step_id,
                step.fire_at.as_str()
            )
        }
        Decision::StepSkipped(step) | Decision::CancelPropagated(step) => {
            write!(f, " {}", step.step_id)
        }
        Decision::TimerSet(timer) => write!(f, " {}: at {}", timer.timer_id, timer.at.as_str()),
        Decision::TimerCleared(timer) => write!(f, " {}", timer.timer_id),
        Decision::SignalAwaited(wait) | Decision::SignalAbandoned(wait) => {
            write!(f, " {}", wait.signal_name)
        }
        Decision::GateOpened(gate) => match (misfit_at(gate), &gate.reason) {
            (Some(misfit), _) => write!(f, " {}: {misfit}", gate.gate_id),
            (None, Some(reason)) => write!(f, " {}: {reason}", gate.gate_id),
            (None, None) => write!(f, " {}", gate.gate_id),
        },
        Decision::GateCleared(gate) => write!(f, " {}", gate.gate_id),
        Decision::ChildSpawned(child) => {
            write!(f, " {}, {}", child.child_run_id, child.director_ref)
        }
        Decision::ChildCancelRequested(child) => write!(f, " {}", child.child_run_id),
        _ => Ok(()),
    }
}

fn taken(input: &Input, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match input {
        Input::Signal(signal) => write!(f, " {}", signal.signal_name),
        Input::Cancel(cancel) => write!(f, ": {}", cancel.reason),
        Input::Timer(timer) => write!(f, " {}", timer.timer_id),
        Input::Answer(answer) => write!(f, " {}", answer.gate_id),
        Input::ChildEnded(child) => {
            write!(f, " {}", child.child_run_id)?;
            let why = child.end.error.as_ref();
            why.map_or(Ok(()), |why| write!(f, ": {why}"))
        }
        Input::Refused(why) => write!(f, " {}: {}: {}", why.kind, why.code, why.message),
        Input::Message(_) => Ok(()),
    }
}
