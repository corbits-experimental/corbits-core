//! An agent: the director of a conversation between a person, a model and
//! tools.

use std::num::NonZeroU64;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};

use crate::child::parent_of;
use crate::director::{Cause, Command, Director, DirectorError};
use crate::draft::{Draft, Gate, On};
use crate::event::decision::UsageRecorded;
use crate::event::number::JsNumber;
use crate::event::port::{
    AccessDecision, AccessRequest, InferenceIssued, InferenceOutput, ToolsRunInput,
};
use crate::event::shapes::{
    ApprovalDecision, Attachment, ContentBlock, GateAnswer, GrantRef, InboundMessage,
    InferenceOptions, InferenceSourceRef, MediaSource, ResultBlock, ResultContent, Role, ToolCall,
    ToolResult, Turn,
};
use crate::event::{
    Answer, Call, Decision, Failure, Id, Intent, Issued, Outcome, PortResult, Recorded,
};
use crate::hex;
use crate::json::{jcs, stringify};
use crate::parked::parked_gates;
use crate::sha256::sha256;
use crate::state::RunState;
use crate::tool::{error_result, Tool};
use crate::values::read;

/// The version of the loop below, part of every agent's hash: raise it with
/// any change to what the loop decides.
const LOOP: &str = "agent-1";

const RETRY: &str = "retry-";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// An agent: a model with instructions and tools, that answers a message or
/// holds a conversation. It is a [`Director`] like any other.
///
/// ```
/// use corbits_core::Agent;
///
/// let agent = Agent::new("support")
///     .system_prompt("Help the customer. Be brief.")
///     .conversation();
/// ```
///
/// Before it runs a tool a model asked for, it asks the access port, whose
/// `ask` opens an approval gate. It runs a tool only when it was offered,
/// tells the model what failed, asks again after a failure that may pass,
/// and ends a run that takes more than [`max_turns`](Self::max_turns).
///
/// # What a run opens on
///
/// The run's input is what a person said first:
///
/// - text, or a list of text and media blocks, as it is;
/// - `{ "content": .., "conversation": [..] }`, either or both and nothing
///   beside them: earlier [`Turn`]s, say another run's, and then `content`.
///   Any other form of it fails the run as `invalid-trigger`;
/// - any other value, as its JSON.
///
/// A [`conversation`](Self::conversation) started with `()` waits for its
/// first message.
///
/// # What it does not do
///
/// It decides as the TypeScript SDK's `defineAgent` does, but for this: it
/// offers the tools it is given and lists none of a tools port, it does not
/// compact a conversation, so one the model finds too long fails the run with
/// the model's `context-overflow`, and it has no `before`, `after` and `show`.
///
/// For those, wrap it in a type of your own that implements
/// [`Director`]: look at the cause in `decide` and then have
/// the agent decide, and pass on its `tools`, `modules` and `asks_model`. Its
/// `hash` goes into yours. The examples `a-handoff` and `compaction` do so. A
/// loop that is all your own is a [`DirectorFn`](crate::DirectorFn).
#[derive(Clone, Debug)]
pub struct Agent {
    id: String,
    source: InferenceSourceRef,
    options: InferenceOptions,
    tools: Vec<Tool>,
    max_turns: u64,
    open: bool,
    attempts: u32,
    backoff: Duration,
    gate_timeout: Option<Duration>,
    hash: OnceLock<String>,
}

impl Agent {
    /// An agent runs are started of as `id`: lowercase letters, digits, `-`
    /// and `/`. It has no tools, answers once, takes at most 50 turns to,
    /// and asks a failing model 3 times.
    ///
    /// The id may be a [`DirectorName`](crate::DirectorName). Its types are not
    /// checked here: an agent answers text, whatever the name says of it.
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            source: "default".into(),
            options: InferenceOptions::default(),
            tools: Vec::new(),
            max_turns: 50,
            open: false,
            attempts: 3,
            backoff: Duration::from_secs(1),
            gate_timeout: None,
            hash: OnceLock::new(),
        }
    }

    fn set(mut self, set: impl FnOnce(&mut Self)) -> Self {
        set(&mut self);
        self.hash = OnceLock::new();
        self
    }

    /// What the model is told before the conversation.
    pub fn system_prompt(self, prompt: impl Into<String>) -> Self {
        let prompt = prompt.into();
        self.set(|agent| agent.options.system_prompt = Some(prompt))
    }

    /// Offers the model a tool.
    ///
    /// # Panics
    ///
    /// When it has a tool of that name.
    #[track_caller]
    pub fn tool(self, tool: Tool) -> Self {
        let name = &tool.definition().name;
        let twice = self.tools.iter().any(|t| t.definition().name == *name);
        assert!(!twice, "agent {}: two tools are named {name}", self.id);
        self.set(|agent| agent.tools.push(tool))
    }

    /// The model asked for; the inference adapter's own choice otherwise.
    pub fn model(self, model: impl Into<String>) -> Self {
        let model = model.into();
        self.set(|agent| agent.source.model = Some(model))
    }

    /// Which of the inference adapter's sources is asked, by its id, or by an
    /// [`InferenceSourceRef`] that names a model too.
    pub fn source(self, source: impl Into<InferenceSourceRef>) -> Self {
        let source = source.into();
        self.set(|agent| agent.source = source)
    }

    /// The most tokens a reply may hold, thinking included.
    ///
    /// # Panics
    ///
    /// When it is 0.
    #[track_caller]
    pub fn max_tokens(self, tokens: u64) -> Self {
        let most = NonZeroU64::new(tokens);
        assert!(
            most.is_some(),
            "agent {}: max_tokens must be at least 1",
            self.id
        );
        self.options(|options| options.max_tokens = most)
    }

    /// How freely the model picks its words: 0 for the likeliest, and as far up
    /// as the model takes.
    ///
    /// # Panics
    ///
    /// When it is less than 0, or no finite number.
    #[track_caller]
    pub fn temperature(self, temperature: f64) -> Self {
        let read = JsNumber::try_from(temperature).ok();
        let read = read.filter(|_| temperature >= 0.0);
        assert!(
            read.is_some(),
            "agent {}: temperature must be a number of at least 0, was {temperature}",
            self.id
        );
        self.options(|options| options.temperature = read)
    }

    /// How else the model is asked: whether it thinks first, its effort.
    pub fn options(self, set: impl FnOnce(&mut InferenceOptions)) -> Self {
        self.set(|agent| set(&mut agent.options))
    }

    /// Holds a conversation: a run rests after a reply, for the next
    /// message, and ends when it is cancelled.
    pub fn conversation(self) -> Self {
        self.set(|agent| agent.open = true)
    }

    /// The most turns the model takes to answer one message.
    ///
    /// # Panics
    ///
    /// When it is 0.
    #[track_caller]
    pub fn max_turns(self, turns: u64) -> Self {
        assert!(turns > 0, "agent {}: max_turns must be at least 1", self.id);
        self.set(|agent| agent.max_turns = turns)
    }

    /// How often a model is asked that fails in a way that may pass, and
    /// the wait before the second time, doubled for each one after.
    ///
    /// # Panics
    ///
    /// When `attempts`, which counts the first, is 0.
    #[track_caller]
    pub fn retry(self, attempts: u32, backoff: Duration) -> Self {
        let id = &self.id;
        assert!(attempts > 0, "agent {id}: retry needs at least 1 attempt");
        self.set(|agent| (agent.attempts, agent.backoff) = (attempts, backoff))
    }

    /// How long a person has to answer a gate before the call is refused.
    ///
    /// # Panics
    ///
    /// When it is less than a millisecond.
    #[track_caller]
    pub fn gate_timeout(self, wait: Duration) -> Self {
        let id = &self.id;
        assert!(
            wait >= Duration::from_millis(1),
            "agent {id}: gate_timeout must be at least a millisecond"
        );
        self.set(|agent| agent.gate_timeout = Some(wait))
    }

    /// Everything the loop decides by. What a tool's function does is not:
    /// a port runs it, and the log holds what it answered.
    fn definition(&self) -> Value {
        json!({
            "loop": LOOP,
            "id": self.id,
            "source": self.source,
            "options": self.options,
            "tools": self.tools.iter().map(Tool::definition).collect::<Vec<_>>(),
            "needApproval": self.tools.iter().filter(|t| t.is_held()).map(|t| &t.definition().name).collect::<Vec<_>>(),
            "maxTurns": self.max_turns,
            "open": self.open,
            "attempts": self.attempts,
            "backoffMs": u64::try_from(self.backoff.as_millis()).unwrap_or(u64::MAX).to_string(),
            "gateTimeoutMs": self.gate_timeout.map(|t| t.as_millis().to_string()),
        })
    }
}

impl Director for Agent {
    fn director_ref(&self) -> &str {
        &self.id
    }

    fn hash(&self) -> &str {
        self.hash.get_or_init(|| {
            let hash = sha256(jcs(&self.definition()).as_bytes());
            format!("sha256-{}", hex::encode(&hash))
        })
    }

    fn tools(&self) -> &[Tool] {
        &self.tools
    }

    fn asks_model(&self) -> bool {
        true
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut turn = Turning {
            agent: self,
            run: Draft::new(state, cause),
        };
        turn.unpark(state);
        turn.decide(cause);
        turn.dispatch();
        turn.run.finish()
    }
}

/// One `decide` of an agent.
struct Turning<'a> {
    agent: &'a Agent,
    run: Draft<'a>,
}

impl Turning<'_> {
    /// Clears the gates another director left the run parked at: an answer
    /// there means nothing to an agent, nobody else clears them, and with one
    /// open the agent would wait. A cancel ends the run as it stands.
    fn unpark(&mut self, state: &RunState) {
        if matches!(self.run.on(), On::Cancelled) {
            return;
        }
        for open in parked_gates(state) {
            self.run.close_gate(&open.gate.gate_id);
        }
    }

    fn decide(&mut self, cause: &Cause) {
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
    fn dispatch(&mut self) {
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

/// The turns a run opens on: those said before it, and what its input says.
type Opening = (Vec<Turn>, Option<Vec<ContentBlock>>);

/// Reads the input of a run. An object with a key of the message-like form is
/// that form alone, so no value loses a field to a key's name.
fn opening(input: Result<Value, String>) -> Result<Opening, String> {
    let input = input?;
    let fields = match &input {
        Value::Object(fields) => fields,
        other => {
            let said = blocks(other).unwrap_or_else(|| words(other));
            return Ok((Vec::new(), Some(said)));
        }
    };
    let (content, before) = (fields.get("content"), fields.get("conversation"));
    if content.is_none() && before.is_none() {
        return Ok((Vec::new(), Some(words(&input))));
    }
    let mut keys = fields.keys();
    if let Some(other) = keys.find(|key| !["content", "conversation"].contains(&key.as_str())) {
        return Err(format!(
            "{other} beside content or conversation; send {{ content, conversation? }} alone, \
             or the object under another key"
        ));
    }
    let content = content.map(|content| {
        blocks(content).ok_or("content must be text or a list of text and media blocks")
    });
    let content = content.transpose()?;
    let before: Vec<Turn> = match before {
        Some(turns) => read("conversation", turns).map_err(|why| why.to_string())?,
        None => Vec::new(),
    };
    match unpaired(&before) {
        Some(why) => Err(format!("conversation: {why}")),
        None => Ok((before, content)),
    }
}

/// Text, or a list of text and media blocks, which is not empty.
fn blocks(value: &Value) -> Option<Vec<ContentBlock>> {
    match read("content", value).ok()? {
        ResultContent::Text(text) => Some(vec![ContentBlock::text(text)]),
        ResultContent::Blocks(blocks) if !blocks.is_empty() => {
            Some(blocks.into_iter().map(block).collect())
        }
        _ => None,
    }
}

fn words(value: &Value) -> Vec<ContentBlock> {
    vec![ContentBlock::text(stringify(value))]
}

fn block(block: ResultBlock) -> ContentBlock {
    match block {
        ResultBlock::Text { text, signature } => ContentBlock::Text { text, signature },
        ResultBlock::Image { source, signature } => ContentBlock::Image { source, signature },
        ResultBlock::Audio { source } => ContentBlock::Audio { source },
        ResultBlock::Video { source } => ContentBlock::Video { source },
        ResultBlock::Document {
            source,
            title,
            context,
        } => ContentBlock::Document {
            source,
            title,
            context,
        },
    }
}

/// What breaks the pairs of calls and results in `turns`: a provider refuses
/// either without the other, and an open call would be taken for the run's.
fn unpaired(turns: &[Turn]) -> Option<String> {
    let mut called: Vec<&str> = Vec::new();
    for turn in turns {
        for block in &turn.content {
            if let ContentBlock::ToolResult { call_id, .. } = block {
                let Some(at) = called.iter().position(|id| id == call_id) else {
                    return Some(format!("the result for {call_id} follows no call of it"));
                };
                called.remove(at);
            }
        }
        for block in &turn.content {
            match block {
                ContentBlock::ToolCall { id, .. } if !called.contains(&id.as_str()) => {
                    called.push(id);
                }
                _ => {}
            }
        }
    }
    let open = called.first()?;
    Some(format!("the call {open} has no result"))
}

/// A message as the model reads it: who and what about, when it says, then
/// what it says, or its payload as JSON, then the names of its files. An
/// image or a PDF is shown as itself too.
fn shown(message: &InboundMessage) -> Vec<ContentBlock> {
    let from = message.from.iter().map(|from| format!("From: {from}"));
    let subject = message.subject.iter().map(|s| format!("Subject: {s}"));
    let header: Vec<String> = from.chain(subject).collect();
    let attached = message.attachments.as_deref().unwrap_or_default();
    let files = attached.iter();
    let files: Vec<String> = files
        .map(|file| format!("{} ({})", file.name, file.media_type))
        .collect();
    let body = match (&message.content, &message.payload) {
        (Some(content), _) => content.clone(),
        (None, None) if !files.is_empty() => String::new(),
        (None, payload) => stringify(&Value::Object(payload.clone().unwrap_or_default())),
    };
    let alone = header.is_empty() && files.is_empty();
    let parts = [
        (!header.is_empty()).then(|| header.join("\n")),
        (alone || !body.is_empty()).then_some(body),
        (!files.is_empty()).then(|| format!("Attachments: {}", files.join(", "))),
    ];
    let text = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
    let text = ContentBlock::text(text);
    std::iter::once(text)
        .chain(attached.iter().filter_map(media))
        .collect()
}

/// A file a model reads as it is.
fn media(file: &Attachment) -> Option<ContentBlock> {
    let source = MediaSource::Blob {
        blob: file.blob.clone(),
        media_type: file.media_type.clone(),
        size: file.size,
    };
    if file.media_type.starts_with("image/") {
        let signature = None;
        return Some(ContentBlock::Image { source, signature });
    }
    (*file.media_type == *"application/pdf").then(|| ContentBlock::Document {
        source,
        title: Some(file.name.clone()),
        context: None,
    })
}
