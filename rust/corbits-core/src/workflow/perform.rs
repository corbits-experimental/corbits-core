//! An attempt of a step set to work: its time limit, then what it asks for.

use serde_json::json;

use super::book::Book;
use super::format::{call_id, changed_gate, child_id, id};
use super::record::{Call, Child, Gate, Op, Prompt, Record, What};
use crate::director::Command;
use crate::event::decision::{ChildSpawned, GateOpened, GateType, Parked};
use crate::event::port::{InferenceIssued, ToolsRunInput};
use crate::event::shapes::{InferenceOptions, ToolCall, Turn};
use crate::event::text::NonEmpty;
use crate::event::{Decision, Id, IsoTime, Issued, Name};
use crate::misfit::Problem;
use crate::refs::json_ref;

impl Book<'_> {
    /// Sets the attempt to work, which this code [can](super::carried).
    /// `false` where its answer is there already.
    pub fn perform(&mut self, step: &Id, record: &Record, attempt: u64) -> bool {
        let expires_at = record.timeout_ms.map(|ms| self.after(ms));
        if let Some(at) = &expires_at {
            self.set_timer(&format!("timeout-{step}-{attempt}"), at.clone());
        }
        match &record.what {
            What::Call(call) => self.call_tool(step, attempt, call),
            What::Op(op) => self.send_op(step, attempt, op),
            What::Child(child) => self.spawn(step, attempt, child),
            What::Prompt(prompt) => self.ask_model(step, attempt, prompt),
            What::Gate(gate) => self.ask_person(step, gate, expires_at),
            What::Sleep(sleep) => {
                let at = self.after(sleep.ms);
                self.set_timer(&format!("sleep-{step}"), at);
            }
            What::Until(until) => self.set_timer(&format!("sleep-{step}"), until.at.clone()),
            What::Now {} => return false,
            what @ (What::Signal(_) | What::Message {} | What::Input(_)) => {
                return self.wait(step, what);
            }
            // Whoever sets it to work sees to the undo.
            What::Undo(_) | What::Stop {} => {}
        }
        true
    }

    fn wait(&mut self, step: &Id, what: &What) -> bool {
        if self.early(what).is_some() {
            return false;
        }
        self.await_input(step, what);
        true
    }

    fn call_tool(&mut self, step: &Id, attempt: u64, asked: &Call) {
        let call = ToolCall {
            id: call_id(step, attempt).into_string(),
            name: asked.tool.clone(),
            arguments: asked.with.clone(),
        };
        let grants = Vec::new();
        let run = Issued::ToolsRun(ToolsRunInput { call, grants });
        self.issue(&call_id(step, attempt), run);
    }

    fn send_op(&mut self, step: &Id, attempt: u64, asked: &Op) {
        let Op { module, op, with } = asked;
        let intent_id = call_id(step, attempt);
        let run = self.state.status.run_id.as_deref().unwrap_or_default();
        let call = Command::ModuleCall {
            module: module.clone(),
            op: op.clone(),
            input: with.clone().unwrap_or_default(),
            // One for every attempt, so the module's port can tell a repeat.
            key: Some(format!("{run}/call-{step}")),
            intent_id: Some(intent_id.clone()),
        };
        self.call_op(&intent_id, call);
    }

    fn spawn(&mut self, step: &Id, attempt: u64, child: &Child) {
        // No director is held under what is no name.
        let Ok(name) = Name::new(child.director.as_str()) else {
            return;
        };
        let child_run_id = child_id(&self.state, step, attempt);
        let hash = child.hash.as_deref();
        self.known.spawns(step, &child_run_id);
        self.append(Decision::ChildSpawned(ChildSpawned {
            step_id: Some(step.clone()),
            director_hash: hash.and_then(|hash| NonEmpty::new(hash).ok()),
            ..ChildSpawned::new(
                child_run_id,
                name,
                json_ref(&child.with.clone().unwrap_or_default()),
            )
        }));
    }

    fn ask_model(&mut self, step: &Id, attempt: u64, prompt: &Prompt) {
        let mut ask = InferenceIssued::new(prompt.source.clone(), Vec::new());
        ask.options = Some(InferenceOptions {
            system_prompt: Some(prompt.instructions.clone()),
            ..InferenceOptions::default()
        });
        ask.turns = Some(vec![Turn::user(&prompt.about, self.now().clone())]);
        let call = call_id(step, attempt);
        self.issue(&call, Issued::InferenceComplete(ask));
    }

    fn ask_person(&mut self, step: &Id, gate: &Gate, expires_at: Option<IsoTime>) {
        self.append(Decision::GateOpened(GateOpened {
            step_id: Some(step.clone()),
            request: gate.request.clone(),
            expires_at,
            ..GateOpened::new(step.clone(), gate.gate_type)
        }));
    }

    /// Parks the run at the gate that says what does not fit.
    pub fn park(&mut self, problem: &Problem, seen: u64) {
        self.note_parked(problem.clone(), seen);
        let parked = self.known.held.parked.as_ref().and_then(|parked| {
            let under = &parked.director_hash;
            Parked::new(under, parked.was.as_deref().unwrap_or(under))
        });
        let gate = id(&changed_gate(self.known.held.parks));
        self.append(Decision::GateOpened(GateOpened {
            request: Some(json!({ "problem": problem })),
            parked,
            ..GateOpened::new(gate, GateType::Approval)
        }));
    }
}
