//! Starting a step, by what its kind asks for.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use super::{
    attempt_of, context, deadline, intent_id, invalid_input, step_id, value_ref, wait_timer, Decide,
};
use crate::director::Command;
use crate::document::address::{resolve, spawn_word, Address};
use crate::document::{Due, Step, StepKind};
use crate::event::decision::{SignalWait, StepStarted};
use crate::event::port::{AccessRequest, SendInput, ToolsRunInput};
use crate::event::shapes::ToolCall;
use crate::event::shapes::{OutboundMessage, Recipients};
use crate::event::text::InputId;
use crate::event::{Call, Decision, Failure, Intent, IsoTime, Issued};
use crate::json::stringify;
use crate::refs::json_ref;
use crate::state::{StepPhase, StepView};
use crate::time::{instant_ms, iso_ms};

// Starting a step.
impl Decide<'_> {
    pub(super) fn start(&mut self, id: &str, refused: Option<Failure>) {
        let Some(def) = self.step(id) else {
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
            StepKind::Call(op) => self.call_op(def, step, op, value.unwrap_or_default()),
            StepKind::Receive { .. } => self.receive(def, step, &value.unwrap_or_default()),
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
                let arguments = value.map(|value| fields_of(value, "input"));
                let call = ToolCall {
                    id: format!("{id}-{}", step.attempt),
                    name: tool.clone(),
                    arguments: arguments.unwrap_or_default(),
                };
                let grants = Vec::new();
                self.issue(def, step, Issued::ToolsRun(ToolsRunInput { call, grants }));
            }
            StepKind::Send { to, subject, .. } => {
                let mut message = OutboundMessage::new(Recipients::One(to.clone()));
                message.subject.clone_from(subject);
                message.payload = value.map(|value| fields_of(value, "data"));
                self.issue(def, step, Issued::MessagingSend(SendInput { message }));
            }
            // A map's items and a race's racers start as the workflow
            // schedules them; a wait ends on its timer.
            _ => {}
        }
    }

    fn call_op(&mut self, def: &Step, step: &StepView, called: &str, input: Value) {
        let id = &step.step_id;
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

    /// Takes an input that came before it, or awaits one.
    pub(super) fn receive(&mut self, def: &Step, step: &StepView, of: &Value) {
        let StepKind::Receive { input, accepts, .. } = &def.kind else {
            return;
        };
        if self.take_held(def, step, input, accepts.as_deref(), of) {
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
    pub(super) fn takes(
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

    /// Where the child of a step that starts one goes as the run stands, and
    /// whether the workflow fixes it.
    pub(super) fn address(&self, def: &Step, id: &str) -> Option<Result<(Address, bool), Failure>> {
        let child = def.child()?;
        let read = context(self.d.state());
        Some(resolve(id, child, self.bound, &read))
    }

    /// Starts a child at once when the definition fixed where it goes, else
    /// after one `access.decide`.
    pub(super) fn start_child(&mut self, def: &Step, step: &StepView) {
        let to = match self.address(def, &step.step_id) {
            Some(Ok((to, true))) => return self.spawn_first(def, step, &to),
            Some(Ok((to, false))) => to,
            Some(Err(error)) => return self.fail(def, step, error, true),
            None => return,
        };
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
    pub(super) fn spawn_first(&mut self, def: &Step, step: &StepView, to: &Address) {
        let n = match def.kind {
            StepKind::Run { .. } => step.attempt,
            _ => 1,
        };
        let input = step.input.clone().unwrap_or_else(|| value_ref(None));
        self.spawn(&step.step_id, to, n, input);
    }

    /// Starts the child access or a person allowed.
    pub(super) fn allowed(&mut self, def: &Step, step: &StepView) {
        match self.address(def, &step.step_id) {
            Some(Ok((to, _))) => self.spawn_first(def, step, &to),
            Some(Err(error)) => self.fail(def, step, error, true),
            None => {}
        }
    }

    /// What access's leave is worth under this workflow, which may have
    /// changed since it was asked.
    pub(super) fn leave(&self, def: &Step, step: &StepView, intent: &Intent) -> Leave {
        let to = match self.address(def, &step.step_id) {
            None => return Leave::Counts,
            Some(Ok((to, false))) => to,
            Some(_) => return Leave::NotNeeded,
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
    pub(super) fn may_start(&mut self, def: Option<&Step>, step: &StepView) {
        match def.filter(|_| !self.held) {
            Some(def) if def.child().is_some() => self.allowed(def, step),
            Some(def) => self.fail_of_another_kind(def, step),
            None => {}
        }
    }

    pub(super) fn word(&self, def: Option<&Step>, id: &str) -> String {
        let to = def.and_then(|def| self.address(def, id)?.ok());
        to.map_or_else(|| "its child".into(), |(to, _)| spawn_word(&to))
    }

    pub(super) fn denied(
        &mut self,
        def: Option<&Step>,
        step: &StepView,
        what: &str,
        reason: Option<&str>,
    ) {
        let why = reason.filter(|why| !why.is_empty());
        let why = why.map(|why| format!(": {why}")).unwrap_or_default();
        let message = format!("step {}: {what}{why}", step.step_id);
        self.fail(def, step, Failure::new("access-denied", message), true);
    }
}

/// What leave to start a child is worth: the workflow fixes the address and
/// needs none, or it was asked for this address, or for another.
pub(super) enum Leave {
    NotNeeded,
    Counts,
    ForAnother,
}

/// What is sent where only an object can be: a value of another kind goes
/// under `key`.
fn fields_of(value: Value, key: &str) -> Map<String, Value> {
    match value {
        Value::Object(fields) => fields,
        other => Map::from_iter([(key.to_owned(), other)]),
    }
}
