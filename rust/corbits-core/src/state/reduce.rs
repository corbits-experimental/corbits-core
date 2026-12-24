//! `reduce(state, event)`: the one fold every consumer reads a run with.
//! It is lenient: an event that names nothing the state holds changes
//! nothing, so any log can be read.

use std::num::NonZeroU64;

use super::shared::Shared;
use crate::event::classed::IntentEvent;
use crate::event::decision::{
    ChildSpawned, Decision, RunStarted, SignalWait, StepAttemptScheduled, StepBy, StepCompleted,
    StepFailed, StepStarted, TurnCompacted, UsageRecorded,
};
use crate::event::input::{Input, SignalInput};
use crate::event::shapes::{ContentBlock, Role, SourceUsage};
use crate::event::{Answer, Call, Event, Id, Issued, Op, Outcome, Payload, PortResult, Recorded};

use super::views::{
    CancelRequested, ChildView, ConversationEntry, GateView, LastUsage, ReceivedSignal, RunState,
    RunStatus, SidecarStatus, SidecarView, StatusView, StepPhase, StepView, TimerView,
};

/// Folds one event into `state`. Whether the event may follow the state is
/// [`validate_transition`](crate::transition::validate_transition)'s to say,
/// not judged here.
pub fn reduce(state: &mut RunState, event: &Event) {
    state.head = event.seq;
    if state.usage.resting && from_outside(&event.payload) {
        state.usage.edit().cycle_turns = 0;
    }
    match &event.payload {
        Payload::Decision(decision) => decide(state, event, decision),
        Payload::Intent(intent) => {
            state.intent_ids.add(&intent.intent_id);
            if let Call::Kernel(Issued::IsolationStop(stop)) = &intent.call {
                set_sidecar(state, &stop.sidecar_id, SidecarStatus::Stopped);
            }
            if let Some(event) = IntentEvent::new(event.clone()) {
                state.in_flight.edit().push(event.into());
            }
        }
        Payload::Outcome(outcome) => answer(state, outcome),
        Payload::Input(input) => take(state, event.seq, input),
        Payload::ModuleInput(input) => state.input_ids.add(&input.input_id),
        Payload::ModuleDecision(_) => {}
    }
    if state.status.open_gates != state.gates.len() {
        state.status.edit().open_gates = state.gates.len();
    }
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

/// The state after `events`, continuing `from`, or from an empty state: the
/// one way to a state for a test of a director too.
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
            let status = state.status.edit();
            let before = status.director_hash.replace(resolved.director_hash.clone());
            let before = before.filter(|before| *before != resolved.director_hash);
            status.times_moved += u64::from(before.is_some());
            status.moved_at = before.is_some().then_some(event.seq);
            status.previous_hash = before.or(status.previous_hash.take());
            status.modules.clone_from(&resolved.modules);
            status.modules.take_if(|modules| modules.is_empty());
        }
        Decision::RunCompleted(completed) => {
            end(state, event, RunStatus::Completed);
            state.status.edit().output.clone_from(&completed.output);
        }
        Decision::RunFailed(failed) => {
            end(state, event, RunStatus::Failed);
            state.status.edit().error = Some(failed.error.clone());
        }
        Decision::RunCancelled(_) => end(state, event, RunStatus::Cancelled),
        Decision::StepStarted(started) => start_step(state, event.seq, started),
        Decision::StepCompleted(completed) => complete_step(state, event.seq, completed),
        Decision::StepFailed(failed) => fail_step(state, event.seq, failed),
        Decision::StepAttemptScheduled(scheduled) => schedule_step(state, event.seq, scheduled),
        Decision::StepSkipped(skipped) => skip_step(state, event.seq, skipped),
        Decision::CancelPropagated(stopped) => stop_step(state, event.seq, stopped),
        Decision::TimerSet(set) => {
            let timers = state.timers.edit();
            timers.retain(|t| t.timer_id != set.timer_id);
            let timer = TimerView {
                timer_id: set.timer_id.clone(),
                at: set.at.clone(),
                fired: false,
            };
            timers.push(timer.into());
        }
        Decision::TimerCleared(cleared) => {
            (state.timers.edit()).retain(|t| t.timer_id != cleared.timer_id);
        }
        Decision::SignalAwaited(wait) => await_signal(state, wait),
        Decision::SignalAbandoned(wait) => {
            if let Some(at) = state.signals.awaited.iter().position(|w| w == wait) {
                state.signals.edit().awaited.remove(at);
            }
        }
        Decision::GateOpened(gate) => state.gates.edit().push(GateView {
            gate: gate.clone(),
            opened_at: event.at.clone(),
        }),
        Decision::GateCleared(cleared) => {
            (state.gates.edit()).retain(|g| g.gate.gate_id != cleared.gate_id);
        }
        Decision::ChildSpawned(spawned) => spawn(state, event, spawned),
        Decision::ChildCancelRequested(child) => {
            if let Some(view) = state.children.get_mut(&child.child_run_id) {
                // A cancel outdoes an input, and the first input stands.
                let is_first = !view.cancel_requested || child.input.is_none();
                if is_first {
                    view.cancel_input.clone_from(&child.input);
                }
                view.cancel_requested = true;
            }
        }
        Decision::MessageSent(sent) => state.messages.edit().push((**sent).clone().into()),
        Decision::ValuesErased(erased) => {
            // Only an erasure of every value marks the run erased (§3.7).
            if erased.values.is_none() {
                state.status.edit().erased = Some(event.at.clone());
            }
        }
        Decision::TurnAppended(appended) => {
            let usage = state.usage.edit();
            if appended.turn.role == Role::Assistant {
                usage.assistant_turns += 1;
                usage.cycle_turns += 1;
            }
            usage.resting = appended.turn.role == Role::Assistant
                && !(appended.turn.content.iter())
                    .any(|block| matches!(block, ContentBlock::ToolCall { .. }));
            let entry = ConversationEntry {
                seq: event.seq,
                turn: appended.turn.clone(),
            };
            state.conversation.edit().push(entry.into());
        }
        Decision::TurnCompacted(compacted) => compact(state, compacted),
        Decision::UsageRecorded(recorded) => record_usage(state, recorded),
        Decision::Checkpoint(_) => {}
    }
}

fn start(state: &mut RunState, event: &Event, started: &RunStarted) {
    state.status = Shared::new(StatusView {
        status: RunStatus::Running,
        run_id: Some(event.run_id.clone()),
        started_id: Some(event.id.clone()),
        director_ref: Some(started.director_ref.clone()),
        start_hash: started.director_hash.clone(),
        trigger: Some(started.trigger.clone()),
        principal: started.principal.clone(),
        labels: started.labels.clone(),
        pool: started.pool.clone(),
        schedule_to_start_ms: started.schedule_to_start_ms.map(NonZeroU64::get),
        started_at: Some(event.at.clone()),
        ..StatusView::default()
    });
}

fn end(state: &mut RunState, event: &Event, status: RunStatus) {
    let view = state.status.edit();
    view.status = status;
    view.ended_at = Some(event.at.clone());
}

/// Each event of a step writes its view anew from its own data, keeping the
/// input its `step.started` gave.
fn put_step(state: &mut RunState, seq: u64, mut step: StepView) {
    step.settled_seq = step.phase.is_settled().then_some(seq);
    if step.input.is_none() {
        step.input = (state.steps.get(&step.step_id)).and_then(|old| old.input.clone());
    }
    state.steps.insert(step.step_id.clone(), step);
}

fn start_step(state: &mut RunState, seq: u64, started: &StepStarted) {
    let step = StepView {
        input: Some(started.input.clone()),
        ..StepView::new(
            started.step_id.clone(),
            StepPhase::Running,
            started.attempt.get(),
        )
    };
    put_step(state, seq, step);
}

fn complete_step(state: &mut RunState, seq: u64, completed: &StepCompleted) {
    let step = StepView {
        output: Some(completed.output.clone()),
        input_id: completed.input_id.clone(),
        ..StepView::new(
            completed.step_id.clone(),
            StepPhase::Completed,
            completed.attempt.get(),
        )
    };
    put_step(state, seq, step);
}

fn fail_step(state: &mut RunState, seq: u64, failed: &StepFailed) {
    let phase = match failed.routed_to {
        Some(_) => StepPhase::Routed,
        None => StepPhase::Failed,
    };
    let step = StepView {
        error: Some(failed.error.clone()),
        routed_to: failed.routed_to.clone(),
        ..StepView::new(failed.step_id.clone(), phase, failed.attempt.get())
    };
    put_step(state, seq, step);
}

/// A retry keeps the failure it retries.
fn schedule_step(state: &mut RunState, seq: u64, scheduled: &StepAttemptScheduled) {
    let error = (state.steps.get(&scheduled.step_id)).and_then(|step| step.error.clone());
    let attempt = scheduled.next_attempt.get();
    let step = StepView {
        timer_id: Some(scheduled.timer_id.clone()),
        error,
        ..StepView::new(scheduled.step_id.clone(), StepPhase::Scheduled, attempt)
    };
    put_step(state, seq, step);
}

/// A skipped step never started and never will, so its attempt is 0.
fn skip_step(state: &mut RunState, seq: u64, StepBy { step_id, by }: &StepBy) {
    let step = StepView {
        by: by.clone(),
        ..StepView::new(step_id.clone(), StepPhase::Skipped, 0)
    };
    put_step(state, seq, step);
}

/// Only a step that has not settled is stopped.
fn stop_step(state: &mut RunState, seq: u64, StepBy { step_id, by }: &StepBy) {
    let Some(step) = state.steps.get(step_id).filter(|s| !s.phase.is_settled()) else {
        return;
    };
    let step = StepView {
        by: by.clone(),
        ..StepView::new(step_id.clone(), StepPhase::Cancelled, step.attempt)
    };
    put_step(state, seq, step);
}

/// The steps scheduled on a timer that fired may start their next attempt.
fn fire_step_timer(state: &mut RunState, seq: u64, timer_id: &Id) {
    let due: Vec<StepView> = (state.steps.values())
        .filter(|s| s.phase == StepPhase::Scheduled && s.timer_id.as_ref() == Some(timer_id))
        .map(|s| StepView {
            error: s.error.clone(),
            ..StepView::new(s.step_id.clone(), StepPhase::Pending, s.attempt)
        })
        .collect();
    for step in due {
        put_step(state, seq, step);
    }
}

fn spawn(state: &mut RunState, event: &Event, spawned: &ChildSpawned) {
    let view = ChildView {
        child_run_id: spawned.child_run_id.clone(),
        director_ref: spawned.director_ref.clone(),
        director_hash: spawned.director_hash.clone(),
        pool: spawned.pool.clone(),
        schedule_to_start_ms: spawned.schedule_to_start_ms.map(NonZeroU64::get),
        step_id: spawned.step_id.clone(),
        input: spawned.input.clone(),
        cancel_requested: false,
        cancel_input: None,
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
    let outside = |entry: &Shared<ConversationEntry>| !(from..=to).contains(&entry.seq);
    let conversation = state.conversation.edit();
    let at = (conversation.iter())
        .position(|entry| entry.seq >= from)
        .unwrap_or(conversation.len());
    let after = conversation.split_off(at);
    conversation.retain(outside);
    conversation.extend(compacted.summary.iter().map(|turn| {
        Shared::new(ConversationEntry {
            seq: to,
            turn: turn.clone(),
        })
    }));
    conversation.extend(after.into_iter().filter(outside));
}

fn record_usage(state: &mut RunState, recorded: &UsageRecorded) {
    let UsageRecorded { usage, source } = recorded;
    let view = state.usage.edit();
    let spent = SourceUsage {
        source_id: source.source_id.clone(),
        model: source.model.clone(),
        usage: *usage,
    };
    add_usage(&mut view.by_source, spent);
    view.last = Some(LastUsage {
        usage: *usage,
        source: source.clone(),
    });
}

/// Adds what was spent to the row of its source and model.
pub(crate) fn add_usage(rows: &mut Vec<SourceUsage>, spent: SourceUsage) {
    let same =
        |row: &&mut SourceUsage| row.source_id == spent.source_id && row.model == spent.model;
    match rows.iter_mut().find(same) {
        Some(row) => row.usage += spent.usage,
        None => rows.push(spent),
    }
}

/// An outcome takes its intent out of flight, and what it answers changes
/// the views its op feeds.
fn answer(state: &mut RunState, outcome: &Outcome) {
    let asked = (state.in_flight.iter())
        .position(|event| event.intent().intent_id == outcome.intent_id)
        .map(|at| state.in_flight.edit().remove(at));
    let issued = (asked.as_ref()).and_then(|event| match &event.intent().call {
        Call::Kernel(issued) => Some(issued),
        Call::Module { .. } => None,
    });
    let Answer::Kernel(answer) = &outcome.answer else {
        return;
    };
    match (answer.result(), issued) {
        (PortResult::Ok(Recorded::InferenceComplete(_)), _) => {
            let usage = state.usage.edit();
            if usage.inferences == 0 {
                usage.cycle_turns = 0;
            }
            usage.inferences += 1;
            usage.attempts = 0;
        }
        (PortResult::Err(_), _) if answer.op() == Op::InferenceComplete => {
            state.usage.edit().attempts += 1;
        }
        (PortResult::Ok(Recorded::ToolsList(listed)), _) => {
            state.tools = Some(listed.tools.clone().into());
        }
        (PortResult::Ok(Recorded::IsolationStart(started)), _) => {
            state.isolation.edit().push(SidecarView {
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
            let sidecar =
                (state.isolation.edit().iter_mut()).find(|s| s.sidecar_id == deliver.sidecar_id);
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
            set_sidecar(state, sidecar_id, SidecarStatus::Lost);
        }
        _ => {}
    }
}

/// A live sidecar becomes `status`; one already stopped or lost stays so.
fn set_sidecar(state: &mut RunState, sidecar_id: &str, status: SidecarStatus) {
    let live = (state.isolation.edit().iter_mut())
        .find(|s| *s.sidecar_id == *sidecar_id && s.status == SidecarStatus::Live);
    if let Some(sidecar) = live {
        sidecar.status = status;
    }
}

fn take(state: &mut RunState, seq: u64, input: &Input) {
    if !matches!(input, Input::Refused(_)) {
        state.input_ids.add(input.input_id());
    }
    match input {
        Input::Signal(signal) => receive(state, signal),
        Input::Cancel(cancel) => {
            let running = state.status.status == RunStatus::Running;
            if running && state.status.cancel_requested.is_none() {
                state.status.edit().cancel_requested = Some(CancelRequested {
                    reason: cancel.reason.clone(),
                    origin: cancel.origin,
                    principal: cancel.principal.clone(),
                });
            }
        }
        Input::Timer(timer) => {
            let unfired =
                (state.timers.edit().iter_mut()).find(|t| t.timer_id == timer.timer_id && !t.fired);
            if let Some(view) = unfired {
                view.edit().fired = true;
            }
            fire_step_timer(state, seq, &timer.timer_id);
        }
        Input::ChildEnded(ended) => {
            if let Some(view) = state.children.get_mut(&ended.child_run_id) {
                let end = &ended.end;
                view.status = Some(end.status);
                // A second end takes nothing the first one gave.
                view.output = end.output.clone().or(view.output.take());
                view.error = end.error.clone().or(view.error.take());
                view.usage = end.usage.clone().or(view.usage.take());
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
    if state.signals.observed.has(&signal.signal_id) {
        return;
    }
    let signals = state.signals.edit();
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
        let received = ReceivedSignal {
            signal_name: signal.signal_name.clone(),
            signal_id: signal.signal_id.clone(),
            payload: signal.payload.clone(),
            correlation_id: signal.correlation_id.clone(),
            principal: signal.principal.clone(),
        };
        signals.unmatched.push(received.into());
    }
}

/// An await takes the earliest unmatched signal it pairs with, else waits.
fn await_signal(state: &mut RunState, wait: &SignalWait) {
    let signals = state.signals.edit();
    let paired = (signals.unmatched.iter())
        .position(|signal| pairs(wait, &signal.signal_name, signal.correlation_id.as_ref()));
    match paired {
        Some(at) => {
            signals.unmatched.remove(at);
        }
        None => signals.awaited.push(wait.clone()),
    }
}
