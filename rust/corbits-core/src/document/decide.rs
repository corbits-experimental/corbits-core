//! What a workflow does next: the same decisions, and the same log, as the
//! TypeScript SDK's engine makes of the same definition.
//!
//! A cause settles the running step it is of; then whatever is ready starts,
//! again while that readies more; then the run ends once nothing can move.
//!
//! A run that comes from another version, and whose log does not fit this one,
//! is held instead: what comes is settled, and nothing starts, until someone
//! says to go on.

use std::borrow::Cow;
use std::collections::HashSet;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::address::{resolve, spawn_word, Address};
use super::select::{Context, Resolved};
use super::{item_of, racer_ids, step_field, Bound, Flow, LoadedDocument, CHANGED, GATE};
use super::{Due, Placement, Selector, Step, StepKind};
use crate::child::parent_of;
use crate::director::{Cause, Command, DirectorError, Draft, On};
use crate::event::classed::Received;
use crate::event::decision::{
    ChildCancelRequested, ChildSpawned, GateOpened, GateType, Parked, SignalWait,
    StepAttemptScheduled, StepBy, StepCompleted, StepFailed, StepStarted, TimerSet,
};
use crate::event::input::{ChildEnd, ChildStatus};
use crate::event::kind::awaits_input;
use crate::event::port::{AccessDecision, AccessRequest, SendInput, ToolsRunInput};
use crate::event::shapes::{ApprovalDecision, GateAnswer, OutboundMessage, Recipients, Ref};
use crate::event::shapes::{ToolCall, ToolResult};
use crate::event::text::InputId;
use crate::event::{
    Answer, Call, Decision, Failure, Id, Input, Intent, IsoTime, Issued, ModuleInput, Name,
    PortResult, Recorded,
};
use crate::ids::{child_run_id, safe_id};
use crate::json::write_number;
use crate::json::{stringify, to_json};
use crate::parked::parked_gates;
use crate::readers::spawn_order;
use crate::refs::{json_ref, read_ref, ref_value};
use crate::state::{ChildView, GateView, RunState, StepPhase, StepView};
use crate::time::{instant_ms, iso_ms};
use crate::workflow::Misfit;

/// The longest a retry waits.
const DAY_MS: f64 = 86_400_000.0;

/// A step's id, which the definition checked; an item's of a very long one
/// is shortened.
fn step_id(id: &str) -> Id {
    safe_id(id)
}

fn attempt_of(step: &StepView) -> NonZeroU64 {
    NonZeroU64::new(step.attempt).unwrap_or(NonZeroU64::MIN)
}

fn is_live(phase: StepPhase) -> bool {
    !phase.is_settled()
}

fn invalid_input(step: &str, why: &str) -> Failure {
    Failure::new("invalid-input", format!("step {step}: {why}"))
}

fn deadline(step: &str, attempt: u64) -> Id {
    safe_id(&format!("timeout-{step}-{attempt}"))
}

fn wait_timer(step: &str) -> Id {
    safe_id(&format!("wait-{step}"))
}

fn intent_id(step: &Step, id: &str, attempt: u64) -> Id {
    intent_of(step.kind.name(), id, attempt)
}

fn intent_of(kind: &str, id: &str, attempt: u64) -> Id {
    safe_id(&format!("{kind}-{id}-{attempt}"))
}

/// The kinds of step that start a child.
const CHILD: &[&str] = &["run", "loop"];

/// The kinds of step that issue something, those together that issue the same.
const ISSUERS: [&[&str]; 4] = [&["tool"], &["send"], &["call"], CHILD];

/// The kinds of step that issue it.
fn issuers(call: &Call) -> &'static [&'static str] {
    let [tool, send, module, child] = ISSUERS;
    match call {
        Call::Kernel(Issued::ToolsRun(_)) => tool,
        Call::Kernel(Issued::MessagingSend(_)) => send,
        Call::Kernel(Issued::AccessDecide(_)) => child,
        Call::Kernel(_) => &[],
        Call::Module { .. } => module,
    }
}

fn value_ref(value: Option<&Value>) -> Ref {
    json_ref(value.unwrap_or(&Value::Null))
}

/// `{ first, second }` in this order, which the log's text keeps and a map
/// here would not.
fn ordered(fields: &[(&str, &Value)]) -> Ref {
    let text = |value: &Value| value_ref(Some(value)).reference["json:".len()..].to_owned();
    let fields: Vec<String> = fields
        .iter()
        .map(|(key, value)| format!("\"{key}\":{}", text(value)))
        .collect();
    Ref {
        reference: format!("json:{{{}}}", fields.join(",")),
    }
}

/// What the run's selectors read.
fn context(state: &RunState) -> Context {
    let field = |of: &mut Map<String, Value>, key: &str, value: Option<Value>| {
        if let Some(value) = value {
            of.insert(key.into(), value);
        }
    };
    let steps = state.steps.iter().map(|(id, step)| {
        let mut held = Map::new();
        field(&mut held, "input", step.input.as_ref().map(ref_value));
        field(&mut held, "output", step.output.as_ref().map(ref_value));
        field(&mut held, "error", step.error.as_ref().map(to_json));
        (id.to_string(), Value::Object(held))
    });
    // A workflow run as a child sees its parent's input, not the wrapper the
    // node builds around it.
    let input = match parent_of(state) {
        Some(link) => {
            let held = link.input["ref"].as_str().unwrap_or_default();
            Some(read_ref(held).unwrap_or(Value::Null))
        }
        None => {
            let trigger = state.status.trigger.as_ref();
            trigger.map(|trigger| trigger.payload.clone())
        }
    };
    Context {
        input,
        steps: steps.collect(),
    }
}

/// What a step `id` comes after is to it.
#[derive(Clone, Copy, PartialEq)]
enum Standing {
    /// It completed, or routed its failure here.
    Done,
    /// Skipped, or routed elsewhere.
    Absent,
    /// Still to come.
    Open,
}

/// What becomes of a step that has not started.
enum Fate {
    Start,
    Wait,
    Skip(String),
}

struct Decide<'a> {
    flow: &'a Flow,
    bound: &'a Bound,
    d: Draft<'a>,
    /// The run is parked: what comes is settled, and nothing starts.
    held: bool,
    /// What the cause holds, as it was written.
    said: Option<Arc<Value>>,
    /// The call the cause answers.
    answered: Option<Id>,
}

/// Where a run stands that may come from another version than this one.
enum Version {
    /// It is under the version it was.
    AsEver,
    /// A person, or a version that takes it over, let it go on.
    GoesOn,
    /// Back under the version it was parked from, where what it asked for is
    /// as it was.
    Back,
    /// It comes from this version, and its log is to be held against the
    /// workflow, which parks it or lets it go on.
    Tried(String),
    /// It waits for a person.
    Parked,
    /// Someone said that it may not go on, and why.
    Denied(String),
}

/// The gate a parked run waits at: one a document parked it at, or that
/// another director did which had the run in between.
fn gate_of(state: &RunState) -> Option<&GateView> {
    let mut own = parked_gates(state).filter(|open| open.gate.gate_id.starts_with(GATE));
    own.next().or_else(|| parked_gates(state).next())
}

fn version_of(loaded: &LoadedDocument, state: &RunState, on: &On<'_>) -> Version {
    let Some(gate) = gate_of(state) else {
        // Every later decision is under the version this head brought.
        let is_new = state.status.moved_at == Some(state.head);
        return match state.status.previous_hash.as_ref().filter(|_| is_new) {
            None => Version::AsEver,
            Some(from) if loaded.takes(from) => Version::GoesOn,
            Some(from) => Version::Tried(from.clone()),
        };
    };
    let answer = match on {
        On::Answer(to, answer) if **to == *gate.gate.gate_id => Some(answer),
        _ => None,
    };
    if let Some(answer) = answer.filter(|answer| !answer.is_approved()) {
        let why = answer.reason.clone();
        return Version::Denied(why.unwrap_or_else(|| "its workflow changed under it".into()));
    }
    let now = state.status.director_hash.as_deref().unwrap_or_default();
    let park = gate.gate.parked.as_ref();
    let was = park.map_or("", |park| &*park.went_on_hash);
    if now == was {
        return Version::Back;
    }
    // What it takes over is no part of its hash, so the version that parked
    // the run may take it over by now.
    if loaded.takes(was) {
        return Version::GoesOn;
    }
    if park.is_some_and(|park| &*park.director_hash == now) {
        return match answer {
            Some(_) => Version::GoesOn,
            None => Version::Parked,
        };
    }
    // What the open gate asks about is no longer what would run.
    Version::Tried(was.to_owned())
}

pub(super) fn decide(
    loaded: &LoadedDocument,
    state: &RunState,
    cause: &Cause,
) -> Result<Vec<Command>, DirectorError> {
    let d = Draft::new(state, cause);
    let version = version_of(loaded, state, &d.on());
    let mut decide = Decide {
        flow: loaded.document.flow(),
        bound: &loaded.bound,
        d,
        // Even the cause that lets it go on is booked first: what was kept
        // while it was parked came before.
        held: !matches!(version, Version::AsEver),
        answered: match cause {
            Cause::Outcome { intent, .. } => Some(intent.intent().intent_id.clone()),
            _ => None,
        },
        said: match cause {
            Cause::Started { .. } => None,
            Cause::Input { event } => event.said.0.clone(),
            Cause::Outcome { event, .. } => event.said.0.clone(),
        },
    };
    if matches!(
        cause.input(),
        Some(Received::Kernel(Input::Cancel(_) | Input::Refused(_)))
    ) {
        decide.cancel();
        return decide.d.finish();
    }
    if let Version::Denied(why) = version {
        decide.d.fail(Failure::new(CHANGED, why));
        return decide.d.finish();
    }
    decide.settle(cause);
    // Judged only now, for the cause may have settled what would not fit.
    let is_back = matches!(version, Version::Back);
    let goes_on = match version {
        Version::GoesOn | Version::Back => true,
        Version::Tried(from) => match decide.misfit() {
            Some((gone, of_another_kind)) => {
                decide.leave_gates(state);
                decide.ask(&from, &gone, &of_another_kind);
                false
            }
            None => true,
        },
        _ => false,
    };
    if goes_on {
        decide.leave_gates(state);
        decide.held = false;
        decide.catch_up(is_back);
    }
    decide.schedule();
    decide.d.finish()
}

/// Whether the run whose state is `state` could go on under this version.
pub(super) fn fits(loaded: &LoadedDocument, state: &RunState) -> Result<(), Misfit> {
    let Some(under) = &state.status.director_hash else {
        return Ok(());
    };
    let now = &*loaded.hash;
    // Without a gate someone may have let it go on under this version, steps
    // gone or not.
    let park = gate_of(state).and_then(|open| open.gate.parked.as_ref());
    let from = park.map_or(&**under, |park| &*park.went_on_hash);
    if now == from || loaded.takes(from) || state.is_terminal() {
        return Ok(());
    }
    let at = state.status.started_at.clone();
    let cause = Cause::Started {
        at: at.unwrap_or_else(|| iso_ms(0)),
    };
    let decide = Decide {
        flow: loaded.document.flow(),
        bound: &loaded.bound,
        d: Draft::new(state, &cause),
        held: true,
        said: None,
        answered: None,
    };
    let texts = |ids: Vec<Id>| ids.iter().map(Id::to_string).collect();
    decide.misfit().map_or(Ok(()), |(gone, of_another_kind)| {
        Err(Misfit::Steps {
            from: from.into(),
            gone: texts(gone),
            of_another_kind: texts(of_another_kind),
        })
    })
}

// A run that comes from another version.
impl Decide<'_> {
    /// What of the log the workflow has no place for, if anything: the steps
    /// that are gone, and those of another kind.
    fn misfit(&self) -> Option<(Vec<Id>, Vec<Id>)> {
        let (mut gone, mut of_another_kind) = (Vec::new(), Vec::new());
        for (id, step) in &self.d.state().steps {
            match self.step(id) {
                None => gone.push(id.clone()),
                Some(def)
                    if step.phase == StepPhase::Running
                        && !self.begun_as(step).contains(&def.kind.name()) =>
                {
                    of_another_kind.push(id.clone());
                }
                Some(_) => {}
            }
        }
        let fits = gone.is_empty() && of_another_kind.is_empty();
        (!fits).then_some((gone, of_another_kind))
    }

    /// The kinds a running step can have begun as, told by what its attempt
    /// issued. A run and a loop issue the same, and a map and a race nothing.
    fn begun_as(&self, step: &StepView) -> &'static [&'static str] {
        let (state, id) = (self.d.state(), &step.step_id);
        let asked = |kinds: &&&[&str]| {
            let mut kinds = kinds.iter();
            kinds.any(|kind| state.intent_ids.has(&intent_of(kind, id, step.attempt)))
        };
        if let Some(kinds) = ISSUERS.iter().find(asked) {
            return kinds;
        }
        if !self.awaited_by(id).is_empty() {
            return &["receive"];
        }
        if self.waits(id) {
            return &["wait"];
        }
        match self.child_of(step) {
            Some(_) => CHILD,
            None => &["map", "race"],
        }
    }

    fn waits(&self, id: &Id) -> bool {
        let timer = wait_timer(id);
        let mut timers = self.d.state().timers.iter();
        timers.any(|one| !one.fired && one.timer_id == timer)
    }

    /// The last child the step's attempt spawned, live or completed: of an
    /// earlier attempt the view holds those that failed, or that the step let
    /// go.
    fn child_of(&self, step: &StepView) -> Option<&ChildView> {
        let own = child_run_id(&self.run_id(), &step.step_id, step.attempt);
        let of_attempt = |child: &&ChildView| {
            child.step_id.as_ref() == Some(&step.step_id)
                && !child.cancel_requested
                && match child.status {
                    None => true,
                    Some(ChildStatus::Completed) => step.attempt == 1 || child.child_run_id == own,
                    Some(_) => false,
                }
        };
        spawn_order(self.d.state())
            .into_iter()
            .rfind(|child| of_attempt(child))
    }

    /// Clears what the run was parked at in `state`, as the cause came. Nobody
    /// else clears another director's.
    fn leave_gates(&mut self, state: &RunState) {
        for open in parked_gates(state) {
            self.d.close_gate(&open.gate.gate_id);
        }
    }

    /// Asks a person whether the run goes on. A gate of its own for each
    /// change of version, so an answer meant for an earlier one names a gate
    /// not open.
    fn ask(&mut self, from: &str, gone: &[Id], of_another_kind: &[Id]) {
        let state = self.d.state();
        let request = json!({ "problem": {
            "why": "version",
            "stepsNoLongerThere": gone,
            "stepsOfAnotherKind": of_another_kind,
        } });
        let id = safe_id(&format!("{GATE}{}", state.status.times_moved.max(1)));
        let mut gate = GateOpened::new(id, GateType::Approval);
        gate.request = Some(request);
        let under = state.status.director_hash.as_deref();
        gate.parked = Parked::new(under.unwrap_or_default(), from);
        self.d.append(Decision::GateOpened(gate));
    }

    /// Begins what was booked and not begun, for the steps under way the
    /// workflow still has. One it has not is let be, for
    /// nothing waits for it.
    ///
    /// The receives first, as a race starts its racers, so that nothing is
    /// begun for one that a kept input decides.
    fn catch_up(&mut self, is_back: bool) {
        let defs = self.step_ids().into_iter().filter_map(|id| {
            let def = self.step(&id)?.into_owned();
            Some((id, def))
        });
        let (receives, others): (Vec<_>, Vec<_>) =
            defs.partition(|(_, def)| matches!(def.kind, StepKind::Receive { .. }));
        for (id, def) in receives.into_iter().chain(others) {
            if let Some(step) = self.running(&id).filter(|_| !self.has_lost(&id)) {
                self.go_on(&def, &step, is_back);
            }
        }
    }

    /// Whether the step races and its race is decided, so that it is about to
    /// be stopped.
    fn has_lost(&self, id: &str) -> bool {
        let mut steps = self.flow.steps.iter();
        steps.any(|(race, step)| {
            let ids = racer_ids(race, step);
            ids.iter().any(|racer| racer == id) && self.decider(&ids).is_some()
        })
    }

    /// Whether access has answered for a child the step has not started,
    /// before the cause of this decision.
    fn had_leave(&self, step: &StepView) -> bool {
        let asked = intent_of("run", &step.step_id, step.attempt);
        let state = self.d.state();
        self.answered.as_ref() != Some(&asked)
            && state.intent_ids.has(&asked)
            && state.in_flight_intent(&asked).is_none()
            && self.child_of(step).is_none()
    }

    /// The run goes on under another workflow, and the step had leave for a
    /// child it has not started, or waits for a person's. Leave is for the
    /// address it was asked for, which nothing keeps once access has answered:
    /// what this workflow fixes needs none, and for the rest the step fails,
    /// to ask anew by its `retry`.
    fn leave_is_void(&mut self, def: &Step, step: &StepView) {
        let gates = self.d.state().gates.iter();
        let of_step = gates.filter(|gate| gate.gate.step_id.as_ref() == Some(&step.step_id));
        let open: Vec<_> = of_step.map(|gate| gate.gate.gate_id.clone()).collect();
        for gate in open {
            self.d.close_gate(&gate);
        }
        let Some(child) = def.child() else {
            return;
        };
        let read = context(self.d.state());
        match resolve(&step.step_id, child, self.bound, &read) {
            Ok((to, true)) => self.spawn_first(def, step, &to, child.1),
            Ok(_) => self.fail_of_another_address(def, step),
            Err(error) => self.fail(def, step, error, true),
        }
    }

    fn fail_of_another_address(&mut self, def: &Step, step: &StepView) {
        let message = format!(
            "step {}: leave to start its child was asked under another workflow",
            step.step_id
        );
        self.fail(def, step, Failure::new(CHANGED, message), false);
    }

    fn go_on(&mut self, def: &Step, step: &StepView, is_back: bool) {
        // A gate that asks for leave of old is no wait: nobody is to answer
        // it now.
        let is_void = def.child().is_some() && !is_back && self.had_leave(step);
        if !is_void && self.is_under_way(step) {
            return;
        }
        let of = step.input.as_ref().map(ref_value).unwrap_or_default();
        // A race read any input, a map only a list: with another the map would
        // hold no item, and complete having done nothing.
        let same = self.begun_as(step).contains(&def.kind.name())
            && (!matches!(def.kind, StepKind::Map { .. }) || of.is_array());
        if !same {
            return self.fail_of_another_kind(def, step);
        }
        if let StepKind::Receive { input, accepts, .. } = &def.kind {
            return self.receive(def, step, input, accepts.as_deref(), &of);
        }
        if def.child().is_none() {
            return;
        }
        let last = self.child_of(step).cloned();
        if let Some(last) = last.filter(|last| last.status == Some(ChildStatus::Completed)) {
            if matches!(def.kind, StepKind::Loop { .. }) {
                return self.next(def, step, &last, last.output.as_ref());
            }
            // A loop's iteration that was booked, of a step that is a run now.
            let output = last.output.unwrap_or_else(|| value_ref(None));
            return self.complete(step, output, None);
        }
        let asked = intent_id(def, &step.step_id, step.attempt);
        if is_void {
            self.leave_is_void(def, step);
        } else if self.d.state().intent_ids.has(&asked) {
            self.allowed(def, step);
        } else {
            self.start_child(def, step);
        }
    }

    /// Whether something the step began is still to come: a call, a child, an
    /// answer or a time. An input is not, for any may come or none.
    fn is_under_way(&self, step: &StepView) -> bool {
        let (state, id) = (self.d.state(), &step.step_id);
        let mut kinds = ISSUERS.iter().copied().flatten();
        let live = |child: &ChildView| {
            child.step_id.as_ref() == Some(id) && child.status.is_none() && !child.cancel_requested
        };
        kinds.any(|kind| {
            let intent = intent_of(kind, id, step.attempt);
            state.in_flight_intent(&intent).is_some()
        }) || (state.gates.iter()).any(|gate| gate.gate.step_id.as_ref() == Some(id))
            || state.children.values().any(live)
            || self.waits(id)
    }

    /// Fails a step begun as one kind under another version, and under this
    /// one of a kind that nothing it waited for settles.
    fn fail_of_another_kind(&mut self, def: &Step, step: &StepView) {
        let message = format!(
            "step {}: it was begun as another kind of step, and nothing it waited for settles it",
            step.step_id
        );
        self.fail(def, step, Failure::new(CHANGED, message), true);
    }
}

impl Decide<'_> {
    fn view(&self, id: &str) -> Option<&StepView> {
        self.d.state().steps.get(id)
    }

    fn phase(&self, id: &str) -> Option<StepPhase> {
        self.view(id).map(|step| step.phase)
    }

    fn running(&self, id: &str) -> Option<StepView> {
        let step = self.view(id)?;
        (step.phase == StepPhase::Running).then(|| step.clone())
    }

    fn run_id(&self) -> String {
        let run = self.d.state().status.run_id.as_ref();
        run.map(ToString::to_string).unwrap_or_default()
    }

    fn at(&self, ms: f64) -> IsoTime {
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a day at most, or a u64"
        )]
        self.d.after(Duration::from_millis(ms.max(0.0) as u64))
    }

    fn timer(&mut self, timer_id: Id, at: IsoTime) {
        self.d.append(Decision::TimerSet(TimerSet { timer_id, at }));
    }

    /// The step `id` runs: the workflow's own, a race's racer, which reads
    /// the race's input, or a map's item, which reads its item.
    fn step(&self, id: &str) -> Option<Cow<'_, Step>> {
        if let Some(step) = self.flow.step(id) {
            return Some(Cow::Borrowed(step));
        }
        for (race, step) in &self.flow.steps {
            let StepKind::Race(racers) = &step.kind else {
                continue;
            };
            let name = id
                .strip_prefix(race)
                .and_then(|rest| rest.strip_prefix('-'));
            if let Some((_, racer)) = racers.iter().find(|(one, _)| Some(one.as_str()) == name) {
                let mut racer = racer.clone();
                racer.input = Some(Selector::From(format!("steps.{race}.input")));
                return Some(Cow::Owned(racer));
            }
        }
        let (map, index) = item_of(id)?;
        let StepKind::Map { step, .. } = &self.flow.step(map)?.kind else {
            return None;
        };
        let mut item = (**step).clone();
        item.input = Some(Selector::From(format!("steps.{map}.input[{index}]")));
        Some(Cow::Owned(item))
    }

    fn item_ids(&self, map: &str) -> Vec<String> {
        let input = self.view(map).and_then(|step| step.input.as_ref());
        let items = input.map(ref_value).unwrap_or_default();
        let many = items.as_array().map_or(0, Vec::len);
        (0..many).map(|index| format!("{map}-{index}")).collect()
    }

    /// Every step the run has, each map followed by its items and each race
    /// by its racers.
    fn step_ids(&self) -> Vec<String> {
        let mut all = Vec::new();
        for id in self.flow.ids() {
            all.push(id.to_owned());
            let step = self.flow.step(id).expect("an id of the flow");
            all.extend(racer_ids(id, step));
            if matches!(step.kind, StepKind::Map { .. }) {
                all.extend(self.item_ids(id));
            }
        }
        all
    }

    fn evaluate(&self, selector: &Selector) -> Resolved {
        context(self.d.state()).read(selector)
    }
}

// What a step records as it settles.
impl Decide<'_> {
    /// A step that settles before its deadline drops it, and a receive that
    /// settles stops awaiting its input.
    fn drop_deadline(&mut self, step: &StepView) {
        self.d.clear_timer(&deadline(&step.step_id, step.attempt));
        for wait in self.awaited_by(&step.step_id) {
            self.d.append(Decision::SignalAbandoned(wait));
        }
    }

    /// The inputs a receive awaits.
    fn awaited_by(&self, id: &Id) -> Vec<SignalWait> {
        let awaited = self.d.state().signals.awaited.iter();
        let own = awaited
            .filter(|wait| wait.step_id.as_ref() == Some(id) && awaits_input(&wait.signal_name));
        own.cloned().collect()
    }

    fn complete(&mut self, step: &StepView, output: Ref, input_id: Option<InputId>) {
        self.drop_deadline(step);
        let id = step.step_id.clone();
        let mut completed = StepCompleted::new(id, attempt_of(step), output);
        completed.input_id = input_id;
        self.d.append(Decision::StepCompleted(completed));
    }

    /// `last` marks a failure that trying again cannot change. One of a step
    /// the workflow no longer has is settled from the log alone: nothing
    /// tries it again or takes its failure.
    fn fail<'s>(
        &mut self,
        def: impl Into<Option<&'s Step>>,
        step: &StepView,
        error: Failure,
        last: bool,
    ) {
        let def = def.into();
        self.drop_deadline(step);
        let (id, attempt) = (step.step_id.clone(), attempt_of(step));
        let may = !last && error.retryable != Some(false);
        let retry = def
            .and_then(|def| def.retry)
            .filter(|retry| may && step.attempt < retry.attempts);
        if let Some(retry) = retry {
            let failures = i32::try_from(step.attempt - 1).unwrap_or(i32::MAX);
            #[allow(clippy::cast_precision_loss, reason = "a day at most, below")]
            let backoff = retry.backoff_ms as f64 * 2f64.powi(failures);
            let asked = error
                .retry_after_ms
                .map_or(0.0, crate::event::number::JsNumber::get);
            let fire_at = self.at(backoff.max(asked).min(DAY_MS));
            let next = step.attempt + 1;
            let timer_id = safe_id(&format!("retry-{id}-{next}"));
            let failed = StepFailed::new(id.clone(), attempt, error, false);
            self.d.append(Decision::StepFailed(failed));
            self.timer(timer_id.clone(), fire_at.clone());
            let scheduled = StepAttemptScheduled {
                step_id: id,
                next_attempt: attempt.saturating_add(1),
                timer_id,
                fire_at,
            };
            self.d.append(Decision::StepAttemptScheduled(scheduled));
            return;
        }
        let mut failed = StepFailed::new(id, attempt, error, true);
        failed.routed_to = def.and_then(Step::route).map(step_id);
        self.d.append(Decision::StepFailed(failed));
    }

    fn spawn(&mut self, id: &str, to: &Address, n: u64, input: Ref, within: Option<u64>) {
        // A step that was of another kind under another version may have used
        // the number: the next one free, for the kernel takes an id once.
        let mut ids = (n..).map(|n| child_run_id(&self.run_id(), id, n));
        let children = &self.d.state().children;
        let Some(child) = ids.find(|child| !children.contains_key(child)) else {
            return;
        };
        drop(ids);
        let Ok(reference) = Name::new(to.reference.as_str()) else {
            return;
        };
        let mut spawned = ChildSpawned::new(child, reference, input);
        spawned.step_id = Some(step_id(id));
        spawned.director_hash = to.hash.clone().and_then(|hash| hash.try_into().ok());
        spawned.pool = to
            .pool
            .as_ref()
            .and_then(|pool| Name::new(pool.as_str()).ok());
        spawned.schedule_to_start_ms = within.and_then(NonZeroU64::new);
        self.d.append(Decision::ChildSpawned(spawned));
    }

    /// The running step whose effect the intent is, and what the workflow
    /// says it runs, if it still has it. Told from the log alone: the step may
    /// have begun as another kind.
    fn effect(&self, intent: &Intent) -> Option<(StepView, Option<Step>)> {
        let kinds = issuers(&intent.call);
        let mut steps = self.d.state().steps.values();
        let step = steps.find(|step| {
            let is = |kind: &&str| intent_of(kind, &step.step_id, step.attempt) == intent.intent_id;
            step.phase == StepPhase::Running && kinds.iter().any(is)
        })?;
        Some((step.clone(), self.step(&step.step_id).map(Cow::into_owned)))
    }
}

// Starting a step.
impl Decide<'_> {
    fn start(&mut self, id: &str, refused: Option<Failure>) {
        let Some(def) = self.step(id).map(Cow::into_owned) else {
            return;
        };
        let attempt = self.view(id).map_or(1, |step| step.attempt);
        let read = def
            .input
            .as_ref()
            .map_or(Ok(None), |input| self.evaluate(input));
        let due = match &def.kind {
            StepKind::Wait(due) => Some(self.due(due)),
            _ => None,
        };
        let value = read.as_ref().ok().cloned().flatten();
        let written = def.input.as_ref().filter(|_| read.is_ok());
        let written = written.map(|input| context(self.d.state()).written(input));
        let input = written.unwrap_or_else(|| value_ref(None));
        let mut step = StepView::new(step_id(id), StepPhase::Running, attempt);
        step.input = Some(input.clone());
        self.d.append(Decision::StepStarted(StepStarted {
            step_id: step.step_id.clone(),
            attempt: attempt_of(&step),
            input,
        }));
        let why = match (&read, &due, &def.kind) {
            (Err(why), ..) => Some(format!("its input did not resolve: {why}")),
            (_, Some(Err(why)), _) => Some(format!("its wait did not resolve: {why}")),
            (Ok(value), _, StepKind::Map { .. }) if !matches!(value, Some(Value::Array(_))) => {
                let got = stringify(value.as_ref().unwrap_or(&Value::Null));
                Some(format!("a map's input must be a list, got {got}"))
            }
            _ => None,
        };
        let problem = refused.or_else(|| why.map(|why| invalid_input(id, &why)));
        if let Some(problem) = problem {
            return self.fail(&def, &step, problem, true);
        }
        if let Some(ms) = def.timeout_ms {
            let at = self.at(ms);
            self.timer(deadline(id, attempt), at);
        }
        match due {
            Some(Ok(at)) => self.timer(wait_timer(id), at),
            _ => self.dispatch(&def, &step, value),
        }
    }

    /// When a wait is over.
    fn due(&self, due: &Due) -> Result<IsoTime, String> {
        match due {
            #[allow(clippy::cast_precision_loss, reason = "a wait is no such time")]
            Due::ForMs(ms) => Ok(self.at(*ms as f64)),
            Due::Until(until) => {
                let read = self.evaluate(until)?.unwrap_or_default();
                let at = read.as_str().and_then(|text| {
                    let ms = instant_ms(&IsoTime::new(text).ok()?)?;
                    // 30 February has the form, and names no day there is.
                    (iso_ms(ms).as_str()[..19] == text[..19]).then_some(ms)
                });
                let no = || format!("until needs a time, got {}", stringify(&read));
                at.map(iso_ms).ok_or_else(no)
            }
        }
    }

    fn issue(&mut self, def: &Step, step: &StepView, input: Issued) {
        self.d.push(Command::Issue {
            input,
            intent_id: Some(intent_id(def, &step.step_id, step.attempt)),
        });
    }

    fn dispatch(&mut self, def: &Step, step: &StepView, value: Option<Value>) {
        let id = &step.step_id;
        match &def.kind {
            StepKind::Call(called) => {
                let input = value.unwrap_or_default();
                let Some(op) = self.bound.part(called) else {
                    return;
                };
                let shape = op.module.spec().ops().get(op.name);
                let issues = shape.map_or_else(Vec::new, |op| op.input.issues(&input));
                if !issues.is_empty() {
                    let issues = issues.join("; ");
                    let why = format!("its input does not fit {}: {issues}", op.spelled());
                    return self.fail(def, step, invalid_input(id, &why), true);
                }
                // One key on every attempt: one effect per step and run.
                let key = format!("{}/call-{id}", self.run_id());
                self.d.push(Command::ModuleCall {
                    module: op.module.spec().name().into(),
                    op: op.name.into(),
                    input,
                    key: Some(key),
                    intent_id: Some(intent_id(def, id, step.attempt)),
                });
            }
            StepKind::Receive { input, accepts, .. } => {
                let of = value.unwrap_or_default();
                self.receive(def, step, input, accepts.as_deref(), &of);
            }
            // Pure, so it settles in the decision that starts it, and trying
            // again would answer the same.
            StepKind::Compute(code) => match self.bound.call(code, &[value.unwrap_or_default()]) {
                Err(why) => {
                    let message = format!("step {id}: {why}");
                    let error = Failure::new("compute-function", message);
                    self.fail(def, step, error, true);
                }
                Ok(answer) => {
                    let answer = answer.unwrap_or_default();
                    self.complete(step, json_ref(&answer), None);
                }
            },
            StepKind::Run { .. } | StepKind::Loop { .. } => self.start_child(def, step),
            StepKind::Tool(tool) => {
                let arguments = match value {
                    Some(Value::Object(fields)) => fields,
                    other => Map::from_iter(other.map(|other| ("input".to_owned(), other))),
                };
                let call = ToolCall {
                    id: format!("{id}-{}", step.attempt),
                    name: tool.clone(),
                    arguments,
                };
                let grants = Vec::new();
                self.issue(def, step, Issued::ToolsRun(ToolsRunInput { call, grants }));
            }
            StepKind::Send { to, subject, .. } => {
                let mut message = OutboundMessage::new(Recipients::One(to.clone()));
                message.subject.clone_from(subject);
                message.payload = value.map(|value| match value {
                    Value::Object(fields) => fields,
                    other => Map::from_iter([("data".to_owned(), other)]),
                });
                self.issue(def, step, Issued::MessagingSend(SendInput { message }));
            }
            // A map's items and a race's racers start as the workflow
            // schedules them; a wait ends on its timer.
            _ => {}
        }
    }

    /// Takes an input that came before it, or awaits one.
    fn receive(
        &mut self,
        def: &Step,
        step: &StepView,
        input: &str,
        accepts: Option<&str>,
        of: &Value,
    ) {
        if self.take_held(def, step, input, accepts, of) {
            return;
        }
        // Awaited under the input's kind, so a report says what it waits on.
        let mut wait = SignalWait::new(format!("input.{input}"));
        let awaited = self.awaited_by(&step.step_id);
        if !(awaited.iter()).any(|one| one.signal_name == wait.signal_name) {
            wait.step_id = Some(step.step_id.clone());
            self.d.append(Decision::SignalAwaited(wait));
        }
    }

    /// Settles with the first input of its kind, in log order, that it
    /// accepts and no step has taken, however early it came. Whether it did.
    fn take_held(
        &mut self,
        def: &Step,
        step: &StepView,
        kind: &str,
        accepts: Option<&str>,
        of: &Value,
    ) -> bool {
        let (module, name) = kind.split_once(':').unwrap_or_default();
        let state = self.d.state();
        let taken: HashSet<&InputId> = (state.steps.values())
            .filter_map(|step| step.input_id.as_ref())
            .collect();
        let held = state.modules.get(module).map(|held| held.received.clone());
        let held: Vec<_> = (held.iter().flat_map(|held| held.iter()))
            .filter(|input| input.name == name && !taken.contains(&input.input_id))
            .cloned()
            .collect();
        for input in held {
            match self.takes(accepts, &step.step_id, &input.data, of) {
                Ok(false) => continue,
                Ok(true) => {
                    let id = Some(input.input_id.clone());
                    self.complete(step, json_ref(&input.data), id);
                }
                Err(error) => self.fail(def, step, error, false),
            }
            return true;
        }
        false
    }

    /// Whether a receive takes `data`, asked with the step's own input too.
    fn takes(
        &self,
        accepts: Option<&str>,
        id: &str,
        data: &Value,
        of: &Value,
    ) -> Result<bool, Failure> {
        let Some(accepts) = accepts else {
            return Ok(true);
        };
        match self.bound.call(accepts, &[data.clone(), of.clone()]) {
            Ok(said) => Ok(said == Some(Value::Bool(true))),
            Err(why) => {
                let message = format!("step {id}: where threw: {why}");
                Err(Failure::new("receive-function", message))
            }
        }
    }

    /// Starts a child at once when the definition fixed where it goes, else
    /// after one `access.decide`.
    fn start_child(&mut self, def: &Step, step: &StepView) {
        let Some(child) = def.child() else {
            return;
        };
        let placed = child.1;
        let read = context(self.d.state());
        let (to, fixed) = match resolve(&step.step_id, child, self.bound, &read) {
            Ok(resolved) => resolved,
            Err(error) => return self.fail(def, step, error, true),
        };
        if fixed {
            return self.spawn_first(def, step, &to, placed);
        }
        let mut context = Map::from_iter([
            ("stepId".to_owned(), json!(step.step_id)),
            ("ref".to_owned(), json!(to.reference)),
        ]);
        if let Some(pool) = &to.pool {
            context.insert("pool".into(), json!(pool));
        }
        let agent = format!("workflow:{}", self.flow.id);
        let resource = format!("run:{}", self.run_id());
        let mut request = AccessRequest::new(agent, spawn_word(&to), resource);
        request.context = Some(context);
        self.issue(def, step, Issued::AccessDecide(request));
    }

    /// A run's child is its attempt's; a loop's first iteration is 1.
    fn spawn_first(&mut self, def: &Step, step: &StepView, to: &Address, placed: &Placement) {
        let n = match def.kind {
            StepKind::Run { .. } => step.attempt,
            _ => 1,
        };
        let input = step.input.clone().unwrap_or_else(|| value_ref(None));
        self.spawn(&step.step_id, to, n, input, placed.schedule_to_start_ms);
    }

    /// Starts the child access or a person allowed.
    fn allowed(&mut self, def: &Step, step: &StepView) {
        let Some(child) = def.child() else {
            return;
        };
        let read = context(self.d.state());
        match resolve(&step.step_id, child, self.bound, &read) {
            Ok((to, _)) => self.spawn_first(def, step, &to, child.1),
            Err(error) => self.fail(def, step, error, true),
        }
    }

    /// What access's leave is worth under this workflow, which may have
    /// changed since it was asked.
    fn leave(&self, def: &Step, step: &StepView, intent: &Intent) -> Leave {
        let Some(child) = def.child() else {
            return Leave::Counts;
        };
        let read = context(self.d.state());
        let Ok((to, false)) = resolve(&step.step_id, child, self.bound, &read) else {
            return Leave::NotNeeded;
        };
        let asked = match &intent.call {
            Call::Kernel(Issued::AccessDecide(request)) => request.context.as_ref(),
            _ => None,
        };
        let is = |key: &str, now: Option<&str>| {
            asked.and_then(|asked| asked.get(key)) == now.map(|now| json!(now)).as_ref()
        };
        if is("ref", Some(&to.reference)) && is("pool", to.pool.as_deref()) {
            Leave::Counts
        } else {
            Leave::ForAnother
        }
    }

    /// Its child may start: at once, or, in a parked run, once that goes on.
    fn may_start(&mut self, def: Option<&Step>, step: &StepView) {
        match def.filter(|_| !self.held) {
            Some(def) if def.child().is_some() => self.allowed(def, step),
            Some(def) => self.fail_of_another_kind(def, step),
            None => {}
        }
    }

    fn word(&self, def: Option<&Step>, id: &str) -> String {
        let read = context(self.d.state());
        let to = def
            .and_then(Step::child)
            .and_then(|child| resolve(id, child, self.bound, &read).ok());
        to.map_or_else(|| "its child".into(), |(to, _)| spawn_word(&to))
    }

    fn denied(&mut self, def: Option<&Step>, step: &StepView, what: &str, reason: Option<&str>) {
        let why = reason.filter(|why| !why.is_empty());
        let why = why.map(|why| format!(": {why}")).unwrap_or_default();
        let message = format!("step {}: {what}{why}", step.step_id);
        self.fail(def, step, Failure::new("access-denied", message), true);
    }
}

/// What leave to start a child is worth: the workflow fixes the address and
/// needs none, or it was asked for this address, or for another.
enum Leave {
    NotNeeded,
    Counts,
    ForAnother,
}

/// Whether JavaScript's `if` takes the value, as a loop's `while` is read.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(said)) => *said,
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

// What a cause settles.
impl Decide<'_> {
    fn settle(&mut self, cause: &Cause) {
        if let Some((intent, outcome)) = cause.outcome() {
            return match &outcome.answer {
                Answer::Module { result, .. } => self.on_call(intent, result),
                Answer::Kernel(answer) => self.on_outcome(intent, answer.result()),
            };
        }
        match cause.input() {
            Some(Received::Module(input)) => self.on_module_input(input),
            Some(Received::Kernel(Input::ChildEnded(input))) => {
                self.on_child(&input.child_run_id, &input.end);
            }
            Some(Received::Kernel(Input::Answer(input))) => {
                self.on_answer(&input.gate_id, &input.answer);
            }
            Some(Received::Kernel(Input::Timer(input))) => self.on_timer(&input.timer_id),
            _ => {}
        }
    }

    /// The first running receive that takes it, in step-id order, completes
    /// with it, and no other step sees it.
    fn on_module_input(&mut self, input: &ModuleInput) {
        // A parked run keeps it, for the steps that go on to take.
        if self.held {
            return;
        }
        let kind = format!("{}:{}", input.module, input.name);
        for id in self.step_ids() {
            let (Some(step), Some(def)) = (self.running(&id), self.step(&id)) else {
                continue;
            };
            let def = def.into_owned();
            let StepKind::Receive {
                input: of, accepts, ..
            } = &def.kind
            else {
                continue;
            };
            if *of != kind {
                continue;
            }
            let own = step.input.as_ref().map(ref_value).unwrap_or_default();
            match self.takes(accepts.as_deref(), &id, &input.data, &own) {
                Ok(false) => {}
                Ok(true) => {
                    let taken = Some(input.input_id.clone());
                    return self.complete(&step, json_ref(&input.data), taken);
                }
                Err(error) => self.fail(&def, &step, error, false),
            }
        }
    }

    fn on_call(&mut self, intent: &Intent, result: &PortResult<Value>) {
        let Some((step, def)) = self.effect(intent) else {
            return;
        };
        match result {
            PortResult::Ok(output) => self.complete(&step, json_ref(output), None),
            PortResult::Err(error) => self.fail(def.as_ref(), &step, error.clone(), false),
        }
    }

    fn on_outcome(&mut self, intent: &Intent, answer: &PortResult<Recorded>) {
        let Some((step, def)) = self.effect(intent) else {
            return;
        };
        let def = def.as_ref();
        match answer {
            PortResult::Err(error) => self.fail(def, &step, error.clone(), false),
            PortResult::Ok(Recorded::ToolsRun(output)) => {
                let name = match &intent.call {
                    Call::Kernel(Issued::ToolsRun(input)) => input.call.name.as_str(),
                    _ => "",
                };
                self.on_tool(def, name, &step, &output.result);
            }
            PortResult::Ok(Recorded::MessagingSend(output)) => {
                let output = self.said(output);
                self.complete(&step, json_ref(&output), None);
            }
            PortResult::Ok(Recorded::AccessDecide(output)) => {
                let reason = output.reason.as_deref();
                let starts = def.is_some_and(|def| def.child().is_some());
                if let Some(def) = def.filter(|_| output.decision != AccessDecision::Deny) {
                    match self.leave(def, &step, intent) {
                        Leave::NotNeeded => return self.may_start(Some(def), &step),
                        Leave::ForAnother => return self.fail_of_another_address(def, &step),
                        Leave::Counts => {}
                    }
                }
                match output.decision {
                    AccessDecision::Allow => self.may_start(def, &step),
                    AccessDecision::Ask if !starts => self.may_start(def, &step),
                    AccessDecision::Deny => {
                        let what = format!("access denies {}", self.word(def, &step.step_id));
                        self.denied(def, &step, &what, reason);
                    }
                    AccessDecision::Ask => {
                        let gate = format!("approval-{}-{}", step.step_id, step.attempt);
                        let mut opened = GateOpened::new(safe_id(&gate), GateType::Approval);
                        opened.step_id = Some(step.step_id.clone());
                        opened.reason.clone_from(&output.reason);
                        opened.request = output.request.as_ref().map(to_json);
                        self.d.append(Decision::GateOpened(opened));
                    }
                }
            }
            PortResult::Ok(_) => {}
        }
    }

    fn on_tool(&mut self, def: Option<&Step>, name: &str, step: &StepView, result: &ToolResult) {
        // A tool that asks for an answer from outside waits behind a gate,
        // as an agent's call does; the answer completes the step.
        if let Some(pending) = &result.pending {
            let gate = format!("answer-{}-{}", step.step_id, step.attempt);
            let mut opened = GateOpened::new(safe_id(&gate), GateType::Answer);
            opened.step_id = Some(step.step_id.clone());
            opened.request.clone_from(&pending.request);
            return self.d.append(Decision::GateOpened(opened));
        }
        let content = self.said(&result.content);
        if result.is_error == Some(true) {
            let said = match &content {
                Value::String(text) => text.clone(),
                other => stringify(other),
            };
            let id = &step.step_id;
            let message = format!("step {id}: tool {name} answered with an error: {said}");
            // What the tool says of another try is heeded.
            let said = result.error.as_ref();
            let failure = Failure {
                retryable: said.and_then(|error| error.retryable),
                retry_after_ms: said.and_then(|error| error.retry_after_ms),
                ..Failure::new("tool-error", message)
            };
            return self.fail(def, step, failure, false);
        }
        self.complete(step, json_ref(&content), None);
    }

    /// What came in the cause, its keys in the order they were written in.
    fn said(&self, typed: &impl serde::Serialize) -> Value {
        let written = self.said.as_deref();
        written.cloned().unwrap_or_else(|| to_json(typed))
    }

    fn on_answer(&mut self, gate: &str, answer: &GateAnswer) {
        let Some(gate) = self.d.close_gate(gate) else {
            return;
        };
        let id = gate
            .gate
            .step_id
            .map(|id| id.to_string())
            .unwrap_or_default();
        let Some(step) = self.running(&id) else {
            return;
        };
        if gate.gate.gate_type == GateType::Approval {
            let def = self.step(&id).map(Cow::into_owned);
            let def = def.as_ref();
            if answer.decision == Some(ApprovalDecision::Approved) {
                return self.may_start(def, &step);
            }
            let word = self.word(def, &id);
            let what = format!("the request to start {word} was declined");
            return self.denied(def, &step, &what, answer.reason.as_deref().map(str::trim));
        }
        let said = answer.content.clone();
        let said = said.unwrap_or_else(|| answer.reason.clone().unwrap_or_default().into());
        let content = self.said(&said);
        self.complete(&step, json_ref(&content), None);
    }

    fn on_child(&mut self, child: &Id, end: &ChildEnd) {
        let Some(child) = self.d.state().children.get(child).cloned() else {
            return;
        };
        let id = child.step_id.as_deref().unwrap_or_default().to_owned();
        let Some(step) = self.running(&id) else {
            return;
        };
        let def = self.step(&id).map(Cow::into_owned);
        // A child its step let go no longer speaks for it.
        if child.cancel_requested {
            return;
        }
        if end.status != ChildStatus::Completed {
            let status = match end.status {
                ChildStatus::Cancelled => "cancelled",
                _ => "failed",
            };
            let error = end.error.clone().unwrap_or_else(|| {
                let message = format!("step {id}: child run {} {status}", child.child_run_id);
                Failure::new(&format!("child-{status}"), message)
            });
            return self.fail(def.as_ref(), &step, error, false);
        }
        let def = def.filter(|def| matches!(def.kind, StepKind::Loop { .. }));
        if let Some(def) = def {
            // The next iteration is not a parked run's to begin.
            if !self.held {
                self.next(&def, &step, &child, end.output.as_ref());
            }
            return;
        }
        let output = end.output.clone().unwrap_or_else(|| value_ref(None));
        self.complete(&step, output, None);
    }

    fn next(
        &mut self,
        def: &Step,
        step: &StepView,
        child: &crate::state::ChildView,
        output: Option<&Ref>,
    ) {
        let to = Address {
            reference: child.director_ref.to_string(),
            hash: child.director_hash.as_ref().map(ToString::to_string),
            pool: child.pool.as_ref().map(ToString::to_string),
        };
        let input = ref_value(&child.input);
        self.iterate(def, step, &to, &input, output.map(ref_value));
    }

    /// One iteration finished: enough, too many, or another.
    fn iterate(
        &mut self,
        def: &Step,
        step: &StepView,
        to: &Address,
        input: &Value,
        output: Option<Value>,
    ) {
        let StepKind::Loop {
            placed,
            again,
            carry,
            max_iterations: most,
            ..
        } = &def.kind
        else {
            return;
        };
        let id = &step.step_id;
        let children = self.d.state().children.values();
        let iteration = children
            .filter(|child| child.step_id.as_ref() == Some(id))
            .count() as u64;
        let mut given = Map::from_iter([("input".to_owned(), input.clone())]);
        if let Some(output) = &output {
            given.insert("output".into(), output.clone());
        }
        given.insert("iteration".into(), json!(iteration));
        let given = Value::Object(given);
        let call = |name: &str, code: &str| {
            self.bound
                .call(code, std::slice::from_ref(&given))
                .map_err(|why| {
                    Failure::new("loop-function", format!("step {id}: {name} threw: {why}"))
                })
        };
        let more = match call("while", again) {
            Ok(more) => truthy(more.as_ref()),
            Err(error) => return self.fail(def, step, error, false),
        };
        let output = output.unwrap_or_default();
        if !more {
            let count = json!(iteration);
            let done = [
                ("iterations", &count),
                ("input", input),
                ("output", &output),
            ];
            return self.complete(step, ordered(&done), None);
        }
        if iteration >= *most {
            let message = format!(
                "step {id}: while still held after {iteration} iterations, its maxIterations"
            );
            return self.fail(def, step, Failure::new("loop-exhausted", message), false);
        }
        let next = match carry.as_ref().map(|carry| call("carry", carry)) {
            None => output,
            Some(Ok(next)) => next.unwrap_or_default(),
            Some(Err(error)) => return self.fail(def, step, error, false),
        };
        // Every iteration goes where the first went, already allowed.
        let within = placed.schedule_to_start_ms;
        self.spawn(id, to, iteration + 1, json_ref(&next), within);
    }

    /// What a step waits on is let go: its live child is asked to stop, its
    /// gate closed.
    fn let_go(&mut self, id: &str) {
        let live: Vec<Id> = (spawn_order(self.d.state()).into_iter())
            .filter(|child| child.step_id.as_deref() == Some(id))
            .filter(|child| child.status.is_none() && !child.cancel_requested)
            .map(|child| child.child_run_id.clone())
            .collect();
        for child_run_id in live {
            let child = ChildCancelRequested::new(child_run_id);
            self.d.append(Decision::ChildCancelRequested(child));
        }
        let gates: Vec<Id> = (self.d.state().gates.iter())
            .filter(|gate| gate.gate.step_id.as_deref() == Some(id))
            .map(|gate| gate.gate.gate_id.clone())
            .collect();
        for gate in gates {
            self.d.close_gate(&gate);
        }
    }

    /// A wait is over, or a step's deadline has passed.
    fn on_timer(&mut self, timer: &Id) {
        let mut steps = self.d.state().steps.values();
        let step = steps.find(|step| {
            step.phase == StepPhase::Running
                && (*timer == wait_timer(&step.step_id)
                    || *timer == deadline(&step.step_id, step.attempt))
        });
        let Some(step) = step.cloned() else {
            return;
        };
        let id = &step.step_id;
        if *timer == wait_timer(id) {
            let input = step.input.clone().unwrap_or_else(|| value_ref(None));
            return self.complete(&step, input, None);
        }
        self.let_go(id);
        let def = self.step(id).map(Cow::into_owned);
        let ms = def.as_ref().and_then(|def| def.timeout_ms);
        let ms = ms
            .map(|ms| format!(" ({})", write_number(ms)))
            .unwrap_or_default();
        let message = format!("step {id}: did not finish within its timeoutMs{ms}");
        self.fail(def.as_ref(), &step, Failure::new("timeout", message), false);
    }
}

// What starts, and when the run ends.
impl Decide<'_> {
    fn standing(&self, id: &str, dep: &str) -> Standing {
        match self.view(dep) {
            Some(step) => match step.phase {
                StepPhase::Completed => Standing::Done,
                StepPhase::Routed if step.routed_to.as_deref() == Some(id) => Standing::Done,
                StepPhase::Routed | StepPhase::Skipped => Standing::Absent,
                _ => Standing::Open,
            },
            None => Standing::Open,
        }
    }

    /// Whether `dep` is lost to a failure: it failed and routed elsewhere,
    /// or was skipped by a step that was lost.
    fn lost(&self, id: &str, dep: &str) -> bool {
        let mut next = self.view(dep);
        while let Some(step) = next {
            match (step.phase, &step.by) {
                (StepPhase::Routed, _) => return step.routed_to.as_deref() != Some(id),
                (StepPhase::Skipped, Some(by)) => next = self.view(by),
                _ => return false,
            }
        }
        false
    }

    /// The steps a selector reads that have no value.
    fn lacking(&self, selector: &Selector) -> Vec<String> {
        let has = |id: &str, field: &str| {
            let phase = self.phase(id);
            match field {
                "output" => phase == Some(StepPhase::Completed),
                "error" => matches!(phase, Some(StepPhase::Routed | StepPhase::Failed)),
                _ => !matches!(phase, None | Some(StepPhase::Skipped)),
            }
        };
        let paths = selector.lacking(&has).into_iter();
        paths
            .filter_map(|path| step_field(path).map(|(id, _)| id))
            .collect()
    }

    fn fate(&self, id: &str, step: &Step) -> Fate {
        let at = |dep: &str| self.standing(id, dep);
        if step.after.iter().any(|dep| at(dep) == Standing::Open) {
            return Fate::Wait;
        }
        let gone = |dep: &str| self.lost(id, dep);
        let lack: Vec<String> = step
            .selectors()
            .into_iter()
            .flat_map(|one| self.lacking(one))
            .collect();
        if let Some(first) = lack.first() {
            let by = lack.iter().find(|dep| gone(dep)).unwrap_or(first);
            return Fate::Skip(by.clone());
        }
        let only = step.after_only();
        if let Some(away) = only.iter().find(|dep| gone(dep)) {
            return Fate::Skip((*away).into());
        }
        if let Some(first) = only.first() {
            if !only.iter().any(|dep| at(dep) == Standing::Done) {
                return Fate::Skip((*first).into());
            }
        }
        let routes = self.flow.sources(id);
        let Some(first) = routes.first() else {
            return Fate::Start;
        };
        let here = |source: &&str| {
            let step = self.view(source);
            step.is_some_and(|step| step.routed_to.as_deref() == Some(id))
        };
        if routes.iter().any(here) {
            return Fate::Start;
        }
        if routes.iter().any(|source| at(source) == Standing::Open) {
            return Fate::Wait;
        }
        Fate::Skip((*first).into())
    }

    fn skip(&mut self, id: &str, by: Option<&str>) {
        let mut skipped = StepBy::new(step_id(id));
        skipped.by = by.map(step_id);
        self.d.append(Decision::StepSkipped(skipped));
    }

    fn consider(&mut self, id: &str) {
        let flow = self.flow;
        let Some(step) = flow.step(id) else {
            return;
        };
        match self.fate(id, step) {
            Fate::Wait => return,
            Fate::Skip(by) => return self.skip(id, Some(&by)),
            Fate::Start => {}
        }
        let Some(when) = &step.when else {
            return self.start(id, None);
        };
        let why = match self.evaluate(when) {
            Ok(Some(Value::Bool(true))) => return self.start(id, None),
            Ok(Some(Value::Bool(false))) => return self.skip(id, None),
            Ok(value) => {
                let got = stringify(&value.unwrap_or_default());
                format!("its when must read true or false, got {got}")
            }
            Err(why) => format!("its when did not resolve: {why}"),
        };
        let message = format!("step {id}: {why}");
        self.start(id, Some(Failure::new("invalid-when", message)));
    }

    /// Starts items in order, at most `concurrency` live at once and none
    /// once more failed than it tolerates; then settles the map.
    fn fill_map(&mut self, id: &str) {
        let flow = self.flow;
        let (Some(map), Some(step)) = (flow.step(id), self.running(id)) else {
            return;
        };
        let StepKind::Map {
            concurrency,
            tolerate,
            ..
        } = &map.kind
        else {
            return;
        };
        // Begun as another kind: what it issued settles it.
        if self.is_under_way(&step) {
            return;
        }
        let ids = self.item_ids(id);
        let within = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
        let limit = concurrency.map_or(ids.len(), within);
        let tolerate = tolerate.map_or(0, within);
        for item in &ids {
            match self.phase(item) {
                Some(StepPhase::Pending) => self.start(item, None),
                Some(_) => {}
                None => {
                    let phases = || ids.iter().filter_map(|id| self.phase(id));
                    let failed = phases().filter(|p| *p == StepPhase::Failed).count();
                    let live = phases().filter(|p| is_live(*p)).count();
                    if failed > tolerate || live >= limit {
                        break;
                    }
                    self.start(item, None);
                }
            }
        }
        let items: Vec<Option<StepView>> = ids.iter().map(|id| self.view(id).cloned()).collect();
        if items.iter().flatten().any(|item| is_live(item.phase)) {
            return;
        }
        let failed: Vec<&StepView> = items
            .iter()
            .flatten()
            .filter(|item| item.phase == StepPhase::Failed)
            .collect();
        if let (Some(first), true) = (failed.first(), failed.len() > tolerate) {
            let error = first.error.clone();
            let mut error = error.unwrap_or_else(|| Failure::new("failed", "it failed"));
            let (item, why) = (&first.step_id, &error.message);
            error.message = format!("step {id}: item {item} failed: {why}");
            return self.fail(map, &step, error, true);
        }
        if items.iter().any(Option::is_none) {
            return;
        }
        let outputs = items
            .iter()
            .flatten()
            .map(|item| item.output.as_ref().map(ref_value).unwrap_or_default());
        self.complete(&step, json_ref(&outputs.collect()), None);
    }

    /// The racer of these that decided their race: the first to settle for
    /// good, which is the first in the log when several did while the run was
    /// parked.
    fn decider(&self, racers: &[String]) -> Option<&StepView> {
        let views = racers.iter().filter_map(|id| self.view(id));
        views
            .filter(|step| matches!(step.phase, StepPhase::Completed | StepPhase::Failed))
            .min_by_key(|step| step.settled_seq)
    }

    /// Starts the racers that wait, then those that act unless one of the
    /// first settled as it started. The first to settle for good decides
    /// the race, and every other is stopped.
    fn fill_race(&mut self, id: &str) {
        let flow = self.flow;
        let (Some(race), Some(step)) = (flow.step(id), self.running(id)) else {
            return;
        };
        // Begun as another kind: what it issued settles it.
        if !matches!(race.kind, StepKind::Race(_)) || self.is_under_way(&step) {
            return;
        }
        let ids = racer_ids(id, race);
        let waits = |racer: &String| {
            let kind = self.step(racer).map(|racer| racer.kind.name());
            matches!(kind, Some("receive" | "wait"))
        };
        let (mut order, acting): (Vec<String>, Vec<String>) = ids.iter().cloned().partition(waits);
        order.extend(acting);
        for racer in &order {
            if self.decider(&ids).is_some() {
                break;
            }
            if matches!(self.phase(racer), None | Some(StepPhase::Pending)) {
                self.start(racer, None);
            }
        }
        let Some(won) = self.decider(&ids).cloned() else {
            return;
        };
        for racer in ids.iter().filter(|racer| **racer != *won.step_id) {
            self.stop(racer, &won.step_id);
        }
        let name = &won.step_id[id.len() + 1..];
        if won.phase == StepPhase::Completed {
            let output = won.output.as_ref().map(ref_value).unwrap_or_default();
            let done = [("winner", &json!(name)), ("output", &output)];
            return self.complete(&step, ordered(&done), None);
        }
        let mut error = won
            .error
            .unwrap_or_else(|| Failure::new("failed", "it failed"));
        error.message = format!("step {id}: racer {name} failed: {}", error.message);
        self.fail(race, &step, error, true);
    }

    /// A loser is stopped by the winner.
    fn stop(&mut self, id: &str, by: &Id) {
        let Some(racer) = self.view(id).cloned() else {
            return self.skip(id, Some(by));
        };
        if !is_live(racer.phase) {
            return;
        }
        self.let_go(id);
        self.drop_deadline(&racer);
        self.d.clear_timer(&wait_timer(id));
        if let Some(timer) = &racer.timer_id {
            self.d.clear_timer(timer);
        }
        let mut stopped = StepBy::new(racer.step_id);
        stopped.by = Some(by.clone());
        self.d.append(Decision::CancelPropagated(stopped));
    }

    /// Starts, skips and fills whatever is ready, again while that readies
    /// more, all within this one decision; then ends the run if nothing can
    /// move.
    fn schedule(&mut self) {
        if self.held || self.d.has_ended() || self.d.state().status.cancel_requested.is_some() {
            return;
        }
        loop {
            let before = self.d.commands().len();
            for id in self.flow.ids() {
                match self.phase(id) {
                    Some(StepPhase::Pending) => self.start(id, None),
                    Some(_) => {}
                    None => self.consider(id),
                }
                self.fill_map(id);
                self.fill_race(id);
            }
            if self.d.commands().len() == before {
                break;
            }
        }
        self.finish();
    }

    /// The first step, in step-id order, whose failure fails the run. One
    /// that ran as a compensation is not among them, so a compensation that
    /// fails never replaces the error it compensates for.
    fn failing(&self, views: &[StepView]) -> Option<StepView> {
        let compensated = |step: &StepView| {
            let def = self.flow.step(&step.step_id);
            step.phase == StepPhase::Routed && def.is_some_and(|def| def.compensate.is_some())
        };
        let compensations: HashSet<&Id> = (views.iter().filter(|step| compensated(step)))
            .filter_map(|step| step.routed_to.as_ref())
            .collect();
        let unhandled = |step: &StepView| {
            let to = step.routed_to.as_deref().unwrap_or_default();
            step.phase == StepPhase::Routed
                && match self.phase(to) {
                    // Of another version, and it never began.
                    None => self.flow.step(to).is_none(),
                    Some(phase) => phase == StepPhase::Skipped,
                }
        };
        let fails = |step: &&StepView| {
            !compensations.contains(&step.step_id)
                && (step.phase == StepPhase::Failed || compensated(step) || unhandled(step))
        };
        views.iter().find(fails).cloned()
    }

    fn finish(&mut self) {
        let views: Vec<StepView> = self
            .flow
            .ids()
            .iter()
            .filter_map(|id| self.view(id).cloned())
            .collect();
        if views.iter().any(|step| is_live(step.phase)) {
            return;
        }
        if let Some(failed) = self.failing(&views) {
            let error = failed.error.unwrap_or_else(|| Failure {
                code: None,
                ..Failure::new("", format!("step {}: failed", failed.step_id))
            });
            return self.d.fail(error);
        }
        let output = match &self.flow.output {
            None => {
                let done = views.iter();
                let done = done.filter(|step| step.phase == StepPhase::Completed);
                let done = done.map(|step| {
                    let output = step.output.as_ref().map(ref_value).unwrap_or_default();
                    (step.step_id.to_string(), output)
                });
                json_ref(&Value::Object(done.collect()))
            }
            Some(output) => match self.evaluate(output) {
                Ok(_) => context(self.d.state()).written(output),
                Err(why) => {
                    let message = format!(
                        "workflow {}: its output did not resolve: {why}{}",
                        self.flow.id,
                        self.skipped_why(output)
                    );
                    return self.d.fail(Failure::new("invalid-output", message));
                }
            },
        };
        let output = Some(output);
        self.d.push(Command::Complete { output });
    }

    /// Why the first step the output reads and has no value from was
    /// skipped.
    fn skipped_why(&self, output: &Selector) -> String {
        let lacking = self.lacking(output);
        let mut skipped = lacking.iter().filter_map(|id| self.view(id));
        match skipped.find(|step| step.phase == StepPhase::Skipped) {
            None => String::new(),
            Some(step) => match &step.by {
                None => format!(": {} was skipped because its when read false", step.step_id),
                Some(by) => format!(": {} was skipped by {by}", step.step_id),
            },
        }
    }

    /// Cancellation is decided once and may only record: every step not yet
    /// settled is marked, in step-id order.
    fn cancel(&mut self) {
        let steps = self.d.state().steps.clone();
        for (id, _) in steps.iter().filter(|(_, step)| is_live(step.phase)) {
            let cancelled = StepBy::new(id.clone());
            self.d.append(Decision::CancelPropagated(cancelled));
        }
    }
}
