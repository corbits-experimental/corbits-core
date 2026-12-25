//! What a workflow does next: the same decisions, and the same log, as the
//! TypeScript SDK's engine makes of the same definition.
//!
//! A cause settles the running step it is of; then whatever is ready starts,
//! again while that readies more; then the run ends once nothing can move.
//!
//! A run that comes from another version, and whose log does not fit this one,
//! is held instead: what comes is settled, and nothing starts, until someone
//! says to go on.

mod schedule;
mod settle;
mod start;
mod version;

use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Map, Value};

use super::address::Address;
use super::select::{Context, Resolved};
use super::{item_of, racer_ids, Bound, Flow, LoadedDocument, CHANGED};
use super::{Selector, Step, StepKind};
use crate::child::parent_of;
use crate::director::{Cause, Command, DirectorError, Draft};
use crate::event::classed::Received;
use crate::event::decision::{
    ChildSpawned, SignalWait, StepAttemptScheduled, StepCompleted, StepFailed, TimerSet,
};
use crate::event::kind::awaits_input;
use crate::event::shapes::Ref;
use crate::event::text::InputId;
use crate::event::{Call, Decision, Failure, Id, Input, Intent, IsoTime, Issued, Name};
use crate::ids::{child_run_id, safe_id};
use crate::json::to_json;
use crate::refs::{json_ref, read_ref, ref_value};
use crate::state::{ChildView, RunState, StepPhase, StepView};

pub(super) use version::fits;
use version::{version_of, Version};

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

/// Whether the child is one that step `id` still waits for.
fn is_live_child_of(child: &ChildView, id: &str) -> bool {
    child.step_id.as_deref() == Some(id) && child.status.is_none() && !child.cancel_requested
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
    fn step(&self, id: &str) -> Option<Step> {
        if let Some(step) = self.flow.step(id) {
            return Some(step.clone());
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
                return Some(racer);
            }
        }
        let (map, index) = item_of(id)?;
        let StepKind::Map { step, .. } = &self.flow.step(map)?.kind else {
            return None;
        };
        let mut item = (**step).clone();
        item.input = Some(Selector::From(format!("steps.{map}.input[{index}]")));
        Some(item)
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

    fn spawn(&mut self, id: &str, to: &Address, n: u64, input: Ref) {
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
        spawned.schedule_to_start_ms = to.within.and_then(NonZeroU64::new);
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
        Some((step.clone(), self.step(&step.step_id)))
    }
}
