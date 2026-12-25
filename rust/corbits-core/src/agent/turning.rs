//! What an agent does next: the turn it asks for, the calls it makes, and
//! when it is done.

use std::time::Duration;

use serde_json::{json, Value};

use super::opening::{opening, shown};
use super::Agent;
use crate::child::parent_of;
use crate::director::{Cause, Command};
use crate::draft::{Draft, Gate, On};
use crate::event::decision::UsageRecorded;
use crate::event::port::{
    AccessDecision, AccessRequest, InferenceIssued, InferenceOutput, ToolsRunInput,
};
use crate::event::shapes::{
    ApprovalDecision, ContentBlock, GateAnswer, GrantRef, Role, ToolCall, ToolResult, Turn,
};
use crate::event::{
    Answer, Call, Decision, Failure, Id, Intent, Issued, Outcome, PortResult, Recorded,
};
use crate::parked::parked_gates;
use crate::state::RunState;
use crate::tool::error_result;

const RETRY: &str = "retry-";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// One `decide` of an agent.
pub(super) struct Turning<'a> {
    pub(super) agent: &'a Agent,
    pub(super) run: Draft<'a>,
}

impl Turning<'_> {
    /// Clears the gates another director left the run parked at: an answer
    /// there means nothing to an agent, nobody else clears them, and with one
    /// open the agent would wait. A cancel ends the run as it stands.
    pub(super) fn unpark(&mut self, state: &RunState) {
        if matches!(self.run.on(), On::Cancelled) {
            return;
        }
        for open in parked_gates(state) {
            self.run.close_gate(&open.gate.gate_id);
        }
    }

    pub(super) fn decide(&mut self, cause: &Cause) {
        match self.run.on() {
            On::Started => self.started(),
            On::Message(input) => {
                let said = shown(&input.message);
                let idle = !self.busy();
                self.said(said);
                if idle {
                    self.infer();
                }
            }
            On::ModelReply(Ok(output)) => {
                let Some((intent, _)) = cause.outcome() else {
                    return;
                };
                self.replied(intent, output, asked_at(cause));
            }
            On::ModelReply(Err(failure)) => self.model_failed(&failure),
            On::Timer(timer) if timer.starts_with(RETRY) => self.infer(),
            On::ToolReply(_, reply) => {
                if let Some((_, outcome)) = cause.outcome() {
                    self.tool_answered(&reply.call().id, outcome);
                }
            }
            On::Outcome(intent, outcome) => self.access_answered(intent, outcome),
            On::Answer(gate, answer) => self.gate_answered(gate, answer),
            On::Expired(gate) => {
                let call = self.run.close_gate(gate).and_then(|g| g.gate.call);
                if let Some(call) = call {
                    let name = &call.name;
                    let why = format!("The request to run {name} was not answered in time.");
                    self.refuse(call, why);
                }
            }
            _ => {}
        }
    }

    fn started(&mut self) {
        let state = self.run.state();
        // A conversation nobody began waits for its first message.
        let nothing = matches!(self.run.input(), Ok(Value::Null));
        if nothing && self.agent.open {
            return;
        }
        match opening(self.run.input().map_err(|why| why.to_string())) {
            Ok((before, said)) => {
                for turn in before {
                    self.run.turn(turn);
                }
                if let Some(said) = said {
                    self.said(said);
                }
                self.infer();
            }
            Err(why) => {
                let of = match parent_of(state) {
                    Some(_) => "input",
                    None => "trigger payload",
                };
                let why = Failure::new("invalid-trigger", format!("{of}: {why}"));
                self.run.fail(why);
            }
        }
    }

    /// What a person says, as a turn.
    fn said(&mut self, said: Vec<ContentBlock>) {
        let turn = Turn {
            content: said,
            ..Turn::user("", self.run.now().clone())
        };
        self.run.turn(turn);
    }

    fn infer(&mut self) {
        let agent = self.agent;
        let tools = agent.tools.iter().map(|t| t.definition().clone()).collect();
        let mut ask = InferenceIssued::new(agent.source.clone(), tools);
        ask.options = Some(agent.options.clone());
        self.run.infer(ask);
    }

    fn replied(&mut self, intent: &Intent, output: &InferenceOutput, asked_at: u64) {
        let asked = match &intent.call {
            Call::Kernel(Issued::InferenceComplete(asked)) => &asked.source,
            _ => return,
        };
        let usage = Decision::UsageRecorded(UsageRecorded {
            usage: output.usage,
            source: output.served.clone().unwrap_or_else(|| asked.clone()),
        });
        let calls = output.turn.tool_calls();
        // A reply that missed a message is not appended: the model is asked
        // again with everything said so far, so none is left unanswered.
        let mut said = self.run.state().conversation.iter();
        if calls.is_empty() && said.any(|e| e.seq > asked_at && e.turn.role == Role::User) {
            self.run.append(usage);
            return self.infer();
        }
        self.run.turn(output.turn.clone());
        self.run.append(usage);
        if calls.is_empty() {
            if !self.agent.open {
                self.run.complete(output.turn.text());
            }
            return;
        }
        if self.run.state().usage.cycle_turns >= self.agent.max_turns {
            let (id, most) = (&self.agent.id, self.agent.max_turns);
            return self.run.fail(Failure::new(
                "max-turns",
                format!("agent {id} asked for a tool and reached max_turns ({most}) turns in one cycle; raise max_turns if the task needs more"),
            ));
        }
        let offered = |call: &ToolCall| {
            let tools = &self.agent.tools;
            tools.iter().any(|t| t.definition().name == call.name)
        };
        let unknown: Vec<_> = calls.iter().filter(|call| !offered(call)).collect();
        for call in unknown {
            let result = error_result(call.id.clone(), format!("unknown tool {}", call.name));
            self.run
                .turn(Turn::tool_result(result, self.run.now().clone()));
        }
        if open_calls(self.run.state()).is_empty() {
            self.infer();
        }
    }

    fn model_failed(&mut self, failure: &Failure) {
        let attempts = self.run.state().usage.attempts;
        // An interrupted call is asked again: it cost, and changed nothing.
        let passes = failure.retryable == Some(true) || failure.is_interrupted();
        if passes && attempts < u64::from(self.agent.attempts) {
            let doublings = u32::try_from(attempts.saturating_sub(1)).unwrap_or(u32::MAX);
            let factor = 2_u32.checked_pow(doublings).unwrap_or(u32::MAX);
            let backoff = self.agent.backoff.saturating_mul(factor);
            let asked = failure.retry_after_ms.map_or(0.0, |ms| ms.get() / 1000.0);
            let wait = backoff.max(Duration::from_secs_f64(asked)).min(DAY);
            let timer = format!("{RETRY}{}", self.run.head());
            return self.run.set_timer(&timer, wait);
        }
        self.run.fail(if passes {
            Failure {
                message: format!(
                    "inference failed after {attempts} attempt{}: {}",
                    if attempts == 1 { "" } else { "s" },
                    failure.message
                ),
                retryable: Some(false),
                ..failure.clone()
            }
        } else {
            failure.clone()
        });
    }

    /// Every call nothing is being done about goes to access.
    pub(super) fn dispatch(&mut self) {
        if self.run.has_ended() || self.run.state().status.cancel_requested.is_some() {
            return;
        }
        let state = self.run.state();
        let gates = state
            .gates
            .iter()
            .filter_map(|g| Some(&g.gate.call.as_ref()?.id));
        let mut handled: Vec<String> = gates.cloned().collect();
        let flying = state
            .in_flight
            .iter()
            .filter_map(|i| match &i.intent().call {
                Call::Kernel(issued) => Some(issued),
                Call::Module { .. } => None,
            });
        let drafted = self.run.commands().iter().filter_map(|c| match c {
            Command::Issue { input, .. } => Some(input),
            _ => None,
        });
        handled.extend(flying.chain(drafted).filter_map(call_of));
        let mut waiting = open_calls(state);
        waiting.retain(|call| !handled.contains(&call.id));
        let resource = format!("run:{}", state.status.run_id.as_deref().unwrap_or_default());
        for call in &waiting {
            let mut request = AccessRequest::new(
                format!("agent:{}", self.agent.id),
                format!("tool:{}", call.name),
                resource.clone(),
            );
            let context = json!({ "callId": call.id, "arguments": call.arguments });
            request.context = context.as_object().cloned();
            let id = self.slot("access", call);
            self.issue(Issued::AccessDecide(request), &id);
        }
    }

    fn access_answered(&mut self, intent: &Intent, outcome: &Outcome) {
        let Call::Kernel(issued @ Issued::AccessDecide(_)) = &intent.call else {
            return;
        };
        let Some(call) = call_of(issued).and_then(|id| self.open_call(&id)) else {
            return;
        };
        let Answer::Kernel(answer) = &outcome.answer else {
            return;
        };
        let output = match answer.result() {
            PortResult::Ok(Recorded::AccessDecide(output)) => output,
            PortResult::Ok(_) => return,
            PortResult::Err(failure) => {
                let why = format!(
                    "Authorization for {} failed: {}",
                    call.name, failure.message
                );
                return self.refuse(call, why);
            }
        };
        match output.decision {
            AccessDecision::Allow if self.held(&call.name) => {
                let gate = Gate::approval(&self.slot("approval", &call)).call(call);
                self.open_gate(gate);
            }
            AccessDecision::Allow => {
                self.run_tool(call, output.matched.clone().unwrap_or_default());
            }
            AccessDecision::Ask => {
                let mut gate = Gate::approval(&self.slot("approval", &call)).call(call);
                if let Some(request) = &output.request {
                    gate = gate.request(request.clone());
                }
                if let Some(reason) = &output.reason {
                    gate = gate.reason(reason);
                }
                self.open_gate(gate);
            }
            AccessDecision::Deny => {
                let denied = format!("Permission denied: {} is not allowed", call.name);
                let why = match &output.reason {
                    Some(reason) => format!("{denied}: {reason}"),
                    None => format!("{denied}."),
                };
                self.refuse(call, why);
            }
        }
    }

    fn held(&self, tool: &str) -> bool {
        let mut tools = self.agent.tools.iter();
        tools.any(|t| t.definition().name == tool && t.is_held())
    }

    fn open_gate(&mut self, gate: Gate) {
        self.run.open_gate(match self.agent.gate_timeout {
            Some(wait) => gate.expires_after(wait),
            None => gate,
        });
    }

    fn run_tool(&mut self, call: ToolCall, grants: Vec<GrantRef>) {
        let id = self.slot("tool", &call);
        self.issue(Issued::ToolsRun(ToolsRunInput { call, grants }), &id);
    }

    fn issue(&mut self, input: Issued, id: &str) {
        let intent_id = Id::new(id).ok();
        self.run.push(Command::Issue { input, intent_id });
    }

    fn tool_answered(&mut self, call: &str, outcome: &Outcome) {
        let Some(call) = self.open_call(call) else {
            return;
        };
        let Answer::Kernel(answer) = &outcome.answer else {
            return;
        };
        match answer.result() {
            PortResult::Ok(Recorded::ToolsRun(output)) => match &output.result.pending {
                Some(pending) => {
                    let mut gate = Gate::answer(&self.slot("answer", &call)).call(call);
                    if let Some(request) = &pending.request {
                        gate = gate.request(request.clone());
                    }
                    self.open_gate(gate);
                }
                None => self.answer_call(ToolResult {
                    call_id: call.id,
                    ..output.result.clone()
                }),
            },
            PortResult::Ok(_) => {}
            PortResult::Err(failure) => {
                let why = format!("{} failed: {}", call.name, failure.message);
                self.refuse(call, why);
            }
        }
    }

    fn gate_answered(&mut self, gate: &str, answer: &GateAnswer) {
        let Some(gate) = self.run.close_gate(gate) else {
            return;
        };
        let held = gate.gate.call.and_then(|call| self.open_call(&call.id));
        let Some(call) = held else {
            return;
        };
        match (answer.decision, &answer.content) {
            (Some(ApprovalDecision::Approved), _) => self.run_tool(call, Vec::new()),
            (Some(ApprovalDecision::Denied), _) => {
                let declined = format!("The request to run {} was declined", call.name);
                let reason = answer.reason.as_deref().unwrap_or_default().trim();
                let why = match reason {
                    "" => format!("{declined}."),
                    reason if reason.ends_with(['.', '!', '?']) => format!("{declined}: {reason}"),
                    reason => format!("{declined}: {reason}."),
                };
                self.refuse(call, why);
            }
            (None, content) => {
                let reason = || answer.reason.clone().unwrap_or_default().into();
                let content = content.clone().unwrap_or_else(reason);
                self.answer_call(ToolResult::new(call.id, content));
            }
        }
    }

    fn refuse(&mut self, call: ToolCall, why: String) {
        self.answer_call(error_result(call.id, why));
    }

    /// Answers a call and, once every call of the turn has its answer, asks
    /// the model again.
    fn answer_call(&mut self, result: ToolResult) {
        self.run
            .turn(Turn::tool_result(result, self.run.now().clone()));
        if open_calls(self.run.state()).is_empty() {
            self.infer();
        }
    }

    fn open_call(&self, id: &str) -> Option<ToolCall> {
        let mut open = open_calls(self.run.state()).into_iter();
        open.find(|call| call.id == id)
    }

    /// An id of a call that is new to the run: a `decide` is of a head of
    /// its own, and a call of a place in its turn.
    fn slot(&self, what: &str, call: &ToolCall) -> String {
        let asked = last_asked(self.run.state()).map(|(_, calls)| calls);
        let index = asked.and_then(|calls| calls.iter().position(|c| c.id == call.id));
        format!("{what}-{}-{}", self.run.head(), index.unwrap_or_default())
    }

    /// Whether a message joins a cycle under way, which will answer it.
    fn busy(&self) -> bool {
        let state = self.run.state();
        !state.in_flight.is_empty()
            || !state.gates.is_empty()
            || state.timers.iter().any(|timer| !timer.fired)
            || !open_calls(state).is_empty()
    }
}

/// The seq of the intent an outcome answers.
fn asked_at(cause: &Cause) -> u64 {
    match cause {
        Cause::Outcome { intent, .. } => intent.seq,
        _ => 0,
    }
}

fn call_of(issued: &Issued) -> Option<String> {
    match issued {
        Issued::ToolsRun(asked) => Some(asked.call.id.clone()),
        Issued::AccessDecide(asked) => {
            let id = asked.context.as_ref()?.get("callId")?;
            Some(id.as_str()?.into())
        }
        _ => None,
    }
}

/// The latest assistant turn's place, and the calls it asked for.
fn last_asked(state: &RunState) -> Option<(usize, Vec<ToolCall>)> {
    let at = (state.conversation.iter()).rposition(|e| e.turn.role == Role::Assistant)?;
    Some((at, state.conversation[at].turn.tool_calls()))
}

/// The calls of the latest assistant turn that no later turn answers.
fn open_calls(state: &RunState) -> Vec<ToolCall> {
    let Some((at, mut calls)) = last_asked(state) else {
        return Vec::new();
    };
    for block in state.conversation[at + 1..]
        .iter()
        .flat_map(|e| &e.turn.content)
    {
        if let ContentBlock::ToolResult { call_id, .. } = block {
            calls.retain(|call| call.id != *call_id);
        }
    }
    calls
}
