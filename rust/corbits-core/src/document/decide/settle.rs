//! What a cause settles: the step it is of, or the gate it answers.

use serde_json::{json, Map, Value};

use super::start::Leave;
use super::{deadline, is_live_child_of, ordered, value_ref, wait_timer, Decide};
use crate::director::Cause;
use crate::document::address::Address;
use crate::document::{Step, StepKind};
use crate::event::classed::Received;
use crate::event::decision::{ChildCancelRequested, GateOpened, GateType};
use crate::event::input::{ChildEnd, ChildStatus};
use crate::event::port::{AccessDecision, AccessOutput};
use crate::event::shapes::ToolResult;
use crate::event::shapes::{ApprovalDecision, GateAnswer, Ref};
use crate::event::{
    Answer, Call, Decision, Failure, Id, Input, Intent, Issued, ModuleInput, PortResult, Recorded,
};
use crate::ids::safe_id;
use crate::json::write_number;
use crate::json::{stringify, to_json};
use crate::readers::spawn_order;
use crate::refs::{json_ref, ref_value};
use crate::state::{ChildView, StepPhase, StepView};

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
    pub(super) fn settle(&mut self, cause: &Cause) {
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
            let Some(step) = self.running(&id) else {
                continue;
            };
            let Some(def) = self.step(&id) else {
                continue;
            };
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
                self.on_access(def, &step, intent, output);
            }
            PortResult::Ok(_) => {}
        }
    }

    fn on_access(
        &mut self,
        def: Option<&Step>,
        step: &StepView,
        intent: &Intent,
        said: &AccessOutput,
    ) {
        if said.decision == AccessDecision::Deny {
            let what = format!("access denies {}", self.word(def, &step.step_id));
            return self.denied(def, step, &what, said.reason.as_deref());
        }
        if let Some(def) = def {
            match self.leave(def, step, intent) {
                Leave::NotNeeded => return self.may_start(Some(def), step),
                Leave::ForAnother => return self.fail_of_another_address(def, step),
                Leave::Counts => {}
            }
        }
        let starts = def.is_some_and(|def| def.child().is_some());
        if said.decision == AccessDecision::Allow || !starts {
            return self.may_start(def, step);
        }
        let gate = format!("approval-{}-{}", step.step_id, step.attempt);
        let mut opened = GateOpened::new(safe_id(&gate), GateType::Approval);
        opened.step_id = Some(step.step_id.clone());
        opened.reason.clone_from(&said.reason);
        opened.request = said.request.as_ref().map(to_json);
        self.d.append(Decision::GateOpened(opened));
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
            let def = self.step(&id);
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
        let def = self.step(&id);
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
                self.iterate(&def, &step, &child, end.output.as_ref());
            }
            return;
        }
        let output = end.output.clone().unwrap_or_else(|| value_ref(None));
        self.complete(&step, output, None);
    }

    /// One iteration finished: enough, too many, or another.
    pub(super) fn iterate(
        &mut self,
        def: &Step,
        step: &StepView,
        child: &ChildView,
        output: Option<&Ref>,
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
        let (input, output) = (ref_value(&child.input), output.map(ref_value));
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
                ("input", &input),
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
        let to = Address {
            reference: child.director_ref.to_string(),
            hash: child.director_hash.as_ref().map(ToString::to_string),
            pool: child.pool.as_ref().map(ToString::to_string),
            within: placed.schedule_to_start_ms,
        };
        self.spawn(id, &to, iteration + 1, json_ref(&next));
    }

    /// What a step waits on is let go: its live child is asked to stop, its
    /// gate closed.
    pub(super) fn let_go(&mut self, id: &str) {
        let live: Vec<Id> = (spawn_order(self.d.state()).into_iter())
            .filter(|child| is_live_child_of(child, id))
            .map(|child| child.child_run_id.clone())
            .collect();
        for child_run_id in live {
            let child = ChildCancelRequested::new(child_run_id);
            self.d.append(Decision::ChildCancelRequested(child));
        }
        self.close_gates_of(id);
    }

    pub(super) fn gates_of(&self, id: &str) -> Vec<Id> {
        let gates = self.d.state().gates.iter();
        let own = gates.filter(|gate| gate.gate.step_id.as_deref() == Some(id));
        own.map(|gate| gate.gate.gate_id.clone()).collect()
    }

    pub(super) fn close_gates_of(&mut self, id: &str) {
        for gate in self.gates_of(id) {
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
        let def = self.step(id);
        let ms = def.as_ref().and_then(|def| def.timeout_ms);
        let ms = ms
            .map(|ms| format!(" ({})", write_number(ms)))
            .unwrap_or_default();
        let message = format!("step {id}: did not finish within its timeoutMs{ms}");
        self.fail(def.as_ref(), &step, Failure::new("timeout", message), false);
    }
}
