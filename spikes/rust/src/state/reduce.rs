//! `reduce(state, event)`: the one fold every consumer reads a run with.
//! It is lenient: an event that names nothing the state holds changes
//! nothing, so any log can be read.

use std::num::NonZeroU64;

use crate::event::decision::{
    ChildSpawned, Decision, RunStarted, SignalWait, StepAttemptScheduled, StepBy, StepCompleted,
    StepFailed, StepStarted, TurnCompacted, UsageRecorded,
};
use crate::event::input::{Input, SignalInput};
use crate::event::shapes::{ContentBlock, Role, SourceUsage};
use crate::event::{Answer, Call, Event, Id, Issued, Outcome, Payload, PortResult, Recorded};

use super::views::{
    CancelRequested, ChildView, ConversationEntry, GateView, LastUsage, ReceivedSignal, RunState,
    RunStatus, SidecarStatus, SidecarView, StepPhase, StepView, TimerView,
};

/// Folds one event into `state`.
pub fn reduce(state: &mut RunState, event: &Event) {
    state.head = event.seq;
    if state.usage.resting && from_outside(&event.payload) {
        state.usage.cycle_turns = 0;
    }
    match &event.payload {
        Payload::Decision(decision) => decide(state, event, decision),
        Payload::Intent(intent) => {
            state.intent_ids.add(&intent.intent_id);
            if let Call::Kernel(Issued::IsolationStop(stop)) = &intent.call {
                set_sidecar(state, &stop.sidecar_id, SidecarStatus::Stopped);
            }
            state.in_flight.push(event.clone());
        }
        Payload::Outcome(outcome) => answer(state, outcome),
        Payload::Input(input) => take(state, input),
        Payload::ModuleInput(input) => state.input_ids.add(&input.input_id),
        Payload::ModuleDecision(_) => {}
    }
    state.status.open_gates = state.gates.len();
}

/// Whether the event brings the run something from outside its own tree: an
/// input, and not one the run itself or its node caused.
fn from_outside(payload: &Payload) -> bool {
    match payload {
        Payload::ModuleInput(_) | Payload::Input(Input::Signal(_)) => true,
        Payload::Input(Input::Message(input)) => input.message.from_run_id.is_none(),
        _ => false,
    }
}

/// `fold(events, from?)`.
pub fn fold<'a>(events: impl IntoIterator<Item = &'a Event>, from: Option<RunState>) -> RunState {
    let mut state = from.unwrap_or_default();
    for event in events {
        reduce(&mut state, event);
    }
    state
}

fn decide(state: &mut RunState, event: &Event, decision: &Decision) {
    match decision {
        Decision::RunStarted(started) => start(state, event, started),
        Decision::DirectorResolved(resolved) => {
            state.status.director_hash = Some(resolved.director_hash.clone());
            state.status.modules.clone_from(&resolved.modules);
            state.status.modules.take_if(|modules| modules.is_empty());
        }
        Decision::RunCompleted(completed) => {
            end(state, event, RunStatus::Completed);
            state.status.output.clone_from(&completed.output);
        }
        Decision::RunFailed(failed) => {
            end(state, event, RunStatus::Failed);
            state.status.error = Some(failed.error.clone());
        }
        Decision::RunCancelled(_) => end(state, event, RunStatus::Cancelled),
        Decision::StepStarted(started) => start_step(state, started),
        Decision::StepCompleted(completed) => complete_step(state, completed),
        Decision::StepFailed(failed) => fail_step(state, failed),
        Decision::StepAttemptScheduled(scheduled) => schedule_step(state, scheduled),
        Decision::StepSkipped(skipped) => skip_step(state, skipped),
        Decision::CancelPropagated(stopped) => stop_step(state, stopped),
        Decision::TimerSet(set) => {
            state.timers.retain(|t| t.timer_id != set.timer_id);
            state.timers.push(TimerView {
                timer_id: set.timer_id.clone(),
                at: set.at.clone(),
                fired: false,
            });
        }
        Decision::TimerCleared(cleared) => state.timers.retain(|t| t.timer_id != cleared.timer_id),
        Decision::SignalAwaited(wait) => await_signal(state, wait),
        Decision::SignalAbandoned(wait) => {
            if let Some(at) = state.signals.awaited.iter().position(|w| w == wait) {
                state.signals.awaited.remove(at);
            }
        }
        Decision::GateOpened(gate) => state.gates.push(GateView {
            gate: gate.clone(),
            opened_at: event.at.clone(),
        }),
        Decision::GateCleared(cleared) => state.gates.retain(|g| g.gate.gate_id != cleared.gate_id),
        Decision::ChildSpawned(spawned) => spawn(state, event, spawned),
        Decision::ChildCancelRequested(child) => {
            if let Some(view) = state.children.get_mut(&child.child_run_id) {
                view.cancel_requested = true;
            }
        }
        Decision::MessageSent(sent) => state.messages.push((**sent).clone()),
        Decision::ValuesErased(erased) => {
            // Only an erasure of every value marks the run erased (§3.7).
            if erased.values.is_none() {
                state.status.erased = Some(event.at.clone());
            }
        }
        Decision::TurnAppended(appended) => {
            if appended.turn.role == Role::Assistant {
                state.usage.assistant_turns += 1;
                state.usage.cycle_turns += 1;
            }
            state.usage.resting = appended.turn.role == Role::Assistant
                && !(appended.turn.content.iter())
                    .any(|block| matches!(block, ContentBlock::ToolCall { .. }));
            state.conversation.push(ConversationEntry {
                seq: event.seq,
                turn: appended.turn.clone(),
            });
        }
        Decision::TurnCompacted(compacted) => compact(state, compacted),
        Decision::UsageRecorded(recorded) => record_usage(state, recorded),
        Decision::Checkpoint(_) => {}
    }
}

fn start(state: &mut RunState, event: &Event, started: &RunStarted) {
    let status = &mut state.status;
    status.status = RunStatus::Running;
    status.run_id = Some(event.run_id.clone());
    status.started_id = Some(event.id.clone());
    status.director_ref = Some(started.director_ref.to_string());
    status.start_hash = started.director_hash.as_ref().map(ToString::to_string);
    status.trigger = Some(started.trigger.clone());
    status.principal.clone_from(&started.principal);
    status.labels.clone_from(&started.labels);
    status.pool.clone_from(&started.pool);
    status.schedule_to_start_ms = started.schedule_to_start_ms.map(NonZeroU64::get);
    status.started_at = Some(event.at.clone());
}

fn end(state: &mut RunState, event: &Event, status: RunStatus) {
    state.status.status = status;
    state.status.ended_at = Some(event.at.clone());
}

/// Each event of a step writes its view anew from its own data, keeping the
/// input its `step.started` gave.
fn put_step(state: &mut RunState, mut step: StepView) {
    if step.input.is_none() {
        step.input = (state.steps.get(&step.step_id)).and_then(|old| old.input.clone());
    }
    state.steps.insert(step.step_id.clone(), step);
}

fn start_step(state: &mut RunState, started: &StepStarted) {
    let step = StepView {
        input: Some(started.input.clone()),
        ..StepView::new(
            started.step_id.clone(),
            StepPhase::Running,
            started.attempt.get(),
        )
    };
    put_step(state, step);
}

fn complete_step(state: &mut RunState, completed: &StepCompleted) {
    let step = StepView {
        output: Some(completed.output.clone()),
        input_id: completed.input_id.clone(),
        ..StepView::new(
            completed.step_id.clone(),
            StepPhase::Completed,
            completed.attempt.get(),
        )
    };
    put_step(state, step);
}

fn fail_step(state: &mut RunState, failed: &StepFailed) {
    let phase = match failed.routed_to {
        Some(_) => StepPhase::Routed,
        None => StepPhase::Failed,
    };
    let step = StepView {
        error: Some(failed.error.clone()),
        routed_to: failed.routed_to.clone(),
        ..StepView::new(failed.step_id.clone(), phase, failed.attempt.get())
    };
    put_step(state, step);
}

/// A retry keeps the failure it retries.
fn schedule_step(state: &mut RunState, scheduled: &StepAttemptScheduled) {
    let error = (state.steps.get(&scheduled.step_id)).and_then(|step| step.error.clone());
    let attempt = scheduled.next_attempt.get();
    let step = StepView {
        timer_id: Some(scheduled.timer_id.clone()),
        error,
        ..StepView::new(scheduled.step_id.clone(), StepPhase::Scheduled, attempt)
    };
    put_step(state, step);
}

/// A skipped step never started and never will, so its attempt is 0.
fn skip_step(state: &mut RunState, StepBy { step_id, by }: &StepBy) {
    let step = StepView {
        by: by.clone(),
        ..StepView::new(step_id.clone(), StepPhase::Skipped, 0)
    };
    put_step(state, step);
}

/// Only a step that has not settled is stopped.
fn stop_step(state: &mut RunState, StepBy { step_id, by }: &StepBy) {
    let Some(step) = state.steps.get(step_id).filter(|s| !s.phase.is_settled()) else {
        return;
    };
    let step = StepView {
        by: by.clone(),
        ..StepView::new(step_id.clone(), StepPhase::Cancelled, step.attempt)
    };
    put_step(state, step);
}

/// The steps scheduled on a timer that fired may start their next attempt.
fn fire_step_timer(state: &mut RunState, timer_id: &Id) {
    let due: Vec<StepView> = (state.steps.values())
        .filter(|s| s.phase == StepPhase::Scheduled && s.timer_id.as_ref() == Some(timer_id))
        .map(|s| StepView {
            error: s.error.clone(),
            ..StepView::new(s.step_id.clone(), StepPhase::Pending, s.attempt)
        })
        .collect();
    for step in due {
        put_step(state, step);
    }
}

fn spawn(state: &mut RunState, event: &Event, spawned: &ChildSpawned) {
    let view = ChildView {
        child_run_id: spawned.child_run_id.clone(),
        director_ref: spawned.director_ref.to_string(),
        director_hash: spawned.director_hash.as_ref().map(ToString::to_string),
        pool: spawned.pool.clone(),
        schedule_to_start_ms: spawned.schedule_to_start_ms.map(NonZeroU64::get),
        step_id: spawned.step_id.clone(),
        input: spawned.input.clone(),
        cancel_requested: false,
        status: None,
        output: None,
        error: None,
        usage: None,
        spawned_seq: event.seq,
    };
    state.children.insert(spawned.child_run_id.clone(), view);
}

/// The compacted range leaves the conversation, and the summary takes its
/// place under the range's last seq, before the first turn at or after
/// `fromSeq`.
fn compact(state: &mut RunState, compacted: &TurnCompacted) {
    let (from, to) = (compacted.from_seq.get(), compacted.to_seq.get());
    let outside = |entry: &ConversationEntry| !(from..=to).contains(&entry.seq);
    let mut conversation = std::mem::take(&mut state.conversation);
    let at = (conversation.iter())
        .position(|entry| entry.seq >= from)
        .unwrap_or(conversation.len());
    let after = conversation.split_off(at);
    conversation.retain(outside);
    conversation.extend(compacted.summary.iter().map(|turn| ConversationEntry {
        seq: to,
        turn: turn.clone(),
    }));
    conversation.extend(after.into_iter().filter(outside));
    state.conversation = conversation;
}

fn record_usage(state: &mut RunState, recorded: &UsageRecorded) {
    let usage = &mut state.usage;
    let source = &recorded.source;
    let row = (usage.by_source.iter_mut())
        .find(|row| row.source_id == source.source_id && row.model == source.model);
    match row {
        Some(row) => row.usage = row.usage + recorded.usage,
        None => usage.by_source.push(SourceUsage {
            source_id: source.source_id.clone(),
            model: source.model.clone(),
            usage: recorded.usage,
        }),
    }
    usage.last = Some(LastUsage {
        usage: recorded.usage,
        source: source.clone(),
    });
}

/// An outcome takes its intent out of flight, and what it answers changes
/// the views its op feeds.
fn answer(state: &mut RunState, outcome: &Outcome) {
    let issued = (state.in_flight.iter())
        .position(|event| match &event.payload {
            Payload::Intent(intent) => intent.intent_id == outcome.intent_id,
            _ => false,
        })
        .map(|at| state.in_flight.remove(at))
        .and_then(|event| match event.event.payload {
            Payload::Intent(intent) => match intent.call {
                Call::Kernel(issued) => Some(issued),
                Call::Module { .. } => None,
            },
            _ => None,
        });
    let Answer::Kernel(result) = &outcome.answer else {
        return;
    };
    match (result, issued) {
        (PortResult::Ok(Recorded::InferenceComplete(_)), _) => {
            if state.usage.inferences == 0 {
                state.usage.cycle_turns = 0;
            }
            state.usage.inferences += 1;
            state.usage.attempts = 0;
        }
        (PortResult::Err(_), _) if outcome.op == "inference.complete" => state.usage.attempts += 1,
        (PortResult::Ok(Recorded::ToolsList(listed)), _) => {
            state.tools = Some(listed.tools.clone());
        }
        (PortResult::Ok(Recorded::IsolationStart(started)), _) => {
            state.isolation.push(SidecarView {
                sidecar_id: started.sidecar_id.clone(),
                public_key: started.public_key.clone(),
                delivered: std::collections::BTreeMap::new(),
                status: SidecarStatus::Live,
            });
        }
        (
            PortResult::Ok(Recorded::IsolationDeliver(hash)),
            Some(Issued::IsolationDeliver(deliver)),
        ) => {
            let sidecar = (state.isolation.iter_mut()).find(|s| s.sidecar_id == deliver.sidecar_id);
            if let Some(sidecar) = sidecar {
                sidecar
                    .delivered
                    .insert(deliver.name.to_string(), hash.envelope_hash.clone());
            }
        }
        (
            PortResult::Err(failure),
            Some(
                Issued::IsolationDeliver(crate::event::port::DeliverIssued { sidecar_id, .. })
                | Issued::IsolationCall(crate::event::port::SidecarCallInput { sidecar_id, .. }),
            ),
        ) if matches!(failure.code(), Some("sidecar-lost" | "not-found")) => {
            set_sidecar(state, &sidecar_id, SidecarStatus::Lost);
        }
        _ => {}
    }
}

/// A live sidecar becomes `status`; one already stopped or lost stays so.
fn set_sidecar(state: &mut RunState, sidecar_id: &str, status: SidecarStatus) {
    let live = (state.isolation.iter_mut())
        .find(|s| *s.sidecar_id == *sidecar_id && s.status == SidecarStatus::Live);
    if let Some(sidecar) = live {
        sidecar.status = status;
    }
}

fn take(state: &mut RunState, input: &Input) {
    if !matches!(input, Input::Refused(_)) {
        state.input_ids.add(input.input_id());
    }
    match input {
        Input::Signal(signal) => receive(state, signal),
        Input::Cancel(cancel) => {
            let running = state.status.status == RunStatus::Running;
            if running && state.status.cancel_requested.is_none() {
                state.status.cancel_requested = Some(CancelRequested {
                    reason: cancel.reason.clone(),
                    origin: cancel.origin,
                    principal: cancel.principal.clone(),
                });
            }
        }
        Input::Timer(timer) => {
            let unfired =
                (state.timers.iter_mut()).find(|t| t.timer_id == timer.timer_id && !t.fired);
            if let Some(view) = unfired {
                view.fired = true;
            }
            fire_step_timer(state, &timer.timer_id);
        }
        Input::ChildEnded(ended) => {
            if let Some(view) = state.children.get_mut(&ended.child_run_id) {
                let end = &ended.end;
                view.status = Some(end.status);
                view.output.clone_from(&end.output);
                view.error.clone_from(&end.error);
                view.usage.clone_from(&end.usage);
            }
        }
        Input::Message(_) | Input::Answer(_) | Input::Refused(_) => {}
    }
}

fn pairs(wait: &SignalWait, name: &str, correlation_id: Option<&String>) -> bool {
    wait.signal_name == name && wait.correlation_id.as_ref() == correlation_id
}

/// A signal takes the earliest await it pairs with; one that pairs with
/// none waits unmatched, unless an await under another name holds its
/// correlation id, and it was misaddressed. A signal id seen before is a
/// redelivery.
fn receive(state: &mut RunState, signal: &SignalInput) {
    let signals = &mut state.signals;
    if signals.observed.has(&signal.signal_id) {
        return;
    }
    signals.observed.add(&signal.signal_id);
    let correlation_id = signal.correlation_id.as_ref();
    let paired =
        (signals.awaited.iter()).position(|wait| pairs(wait, &signal.signal_name, correlation_id));
    if let Some(at) = paired {
        signals.awaited.remove(at);
        return;
    }
    let misaddressed = correlation_id
        .is_some_and(|id| (signals.awaited.iter()).any(|w| w.correlation_id.as_ref() == Some(id)));
    if !misaddressed {
        signals.unmatched.push(ReceivedSignal {
            signal_name: signal.signal_name.clone(),
            signal_id: signal.signal_id.clone(),
            payload: signal.payload.clone(),
            correlation_id: signal.correlation_id.clone(),
            principal: signal.principal.clone(),
        });
    }
}

/// An await takes the earliest unmatched signal it pairs with, else waits.
fn await_signal(state: &mut RunState, wait: &SignalWait) {
    let signals = &mut state.signals;
    let paired = (signals.unmatched.iter())
        .position(|signal| pairs(wait, &signal.signal_name, signal.correlation_id.as_ref()));
    match paired {
        Some(at) => {
            signals.unmatched.remove(at);
        }
        None => signals.awaited.push(wait.clone()),
    }
}
