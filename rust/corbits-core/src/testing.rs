//! What a test of an agent or a director is written with: a model that says
//! what it is told to, a clock that moves with tokio's, and a run of a
//! director alone, with no store, port or runtime. [`crash`] kills a process
//! at any place, and [`check_stores`] asks stores of yours what a runtime
//! asks of them.

mod crash;
mod stores;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use serde_json::{json, Value};

pub use self::crash::{crash, DiesAt};
pub use self::stores::check_stores;
use crate::child::{child_ended, timer_input};
use crate::director::{Command, Director, Directors};
use crate::draft::EXPIRE;
use crate::event::classed::IntentEvent;
use crate::event::input::{ChildEnd, ChildStatus};
use crate::event::kind::awaits_input;
use crate::event::port::{InferenceOutput, ToolOutput as Returned};
use crate::event::shapes::{
    ContentBlock, GateAnswer, InboundMessage, Object, StopReason, TokenUsage, Turn,
};
use crate::event::{Call, Event, Failure, IsoTime, Issued, NewInput, PortResult};
use crate::executor::rehearsal::Rehearsal;
use crate::gates::{meant, was_opened};
use crate::hydrate::hydrate;
use crate::ids::safe_name;
use crate::modules::{InputName, OpName};
use crate::names::{as_ref, read_arguments, read_text, written, ToolName};
use crate::node::accept::accept_input;
use crate::ports::driven::{Inference, InferenceInput, PortContext};
use crate::report::{run_report_in_words, RunReport};
use crate::sealed::Seal;
use crate::state::{RunState, RunStatus};
use crate::time::{instant_ms, iso_ms, Clock};
use crate::tool::{failed_result, ToolOutput};
use crate::workflow::{step_name, Stop, STOP};

/// Whether the step is of this name, as a document or a workflow makes its id
/// of one.
fn is_named(step: &str, name: &str) -> bool {
    step == &*safe_name(name) || step == step_name(name)
}

/// One reply of a [`Scripted`] model: [`say`], [`call_tool`] or a
/// [`Failure`].
#[derive(Clone, Debug)]
pub struct Reply {
    said: Result<Vec<ContentBlock>, Failure>,
    usage: TokenUsage,
}

/// The model says this.
pub fn say(text: impl Into<String>) -> Reply {
    Reply::of(Ok(vec![ContentBlock::text(text)]))
}

/// The model calls a tool, with `()` for one that takes nothing.
///
/// # Panics
///
/// When `arguments` are no JSON object, which is all a model can send.
#[track_caller]
pub fn call_tool(name: impl Into<String>, arguments: impl Serialize) -> Reply {
    let arguments = match serde_json::to_value(arguments) {
        Ok(Value::Object(arguments)) => arguments,
        Ok(Value::Null) => Object::new(),
        _ => panic!("a tool is called with a JSON object"),
    };
    Reply::of(Ok(vec![ContentBlock::ToolCall {
        id: String::new(),
        name: name.into(),
        arguments,
        signature: None,
    }]))
}

impl Reply {
    fn of(said: Result<Vec<ContentBlock>, Failure>) -> Self {
        let usage = TokenUsage::default();
        Self { said, usage }
    }

    /// Both in one turn, as a model that calls several tools at once.
    #[must_use]
    pub fn and(self, other: Self) -> Self {
        let said = match (self.said, other.said) {
            (Ok(mut said), Ok(more)) => {
                said.extend(more);
                Ok(said)
            }
            (Err(failure), _) | (_, Err(failure)) => Err(failure),
        };
        let usage = self.usage + other.usage;
        Self { said, usage }
    }

    /// The same, for this many tokens read and written: a reply costs none
    /// otherwise, and one that is a failure never does.
    #[must_use]
    pub fn costing(mut self, input: u32, output: u32) -> Self {
        (self.usage.input, self.usage.output) = (input.into(), output.into());
        self
    }

    fn output(self, nth: usize, at: IsoTime) -> Result<InferenceOutput, Failure> {
        let mut blocks = self.said?;
        let mut stop = StopReason::End;
        for (i, block) in blocks.iter_mut().enumerate() {
            if let ContentBlock::ToolCall { id, .. } = block {
                *id = format!("call-{nth}-{i}");
                stop = StopReason::ToolUse;
            }
        }
        let turn = Turn {
            content: blocks,
            ..Turn::assistant("", at)
        };
        Ok(InferenceOutput::new(turn, self.usage, stop))
    }
}

impl From<&str> for Reply {
    fn from(text: &str) -> Self {
        say(text)
    }
}

impl From<String> for Reply {
    fn from(text: String) -> Self {
        say(text)
    }
}

impl From<Failure> for Reply {
    fn from(failure: Failure) -> Self {
        Self::of(Err(failure))
    }
}

/// A model that gives the replies it was made with, in order, whatever it is
/// asked.
#[derive(Debug, Default)]
pub struct Scripted {
    replies: Mutex<VecDeque<Reply>>,
    asked: Mutex<Vec<InferenceInput>>,
}

impl Scripted {
    /// A model with these replies. Asked again after the last, it fails.
    pub fn new<R: Into<Reply>>(replies: impl IntoIterator<Item = R>) -> Self {
        Self {
            replies: Mutex::new(replies.into_iter().map(Into::into).collect()),
            asked: Mutex::default(),
        }
    }

    /// What it was asked so far. Give the runtime an `Arc` of it to keep one.
    pub fn asked(&self) -> Vec<InferenceInput> {
        let asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
        asked.clone()
    }
}

#[async_trait::async_trait]
impl Inference for Scripted {
    async fn complete(
        &self,
        input: InferenceInput,
        _: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let nth = {
            let mut asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
            asked.push(input.clone());
            asked.len()
        };
        let mut replies = self.replies.lock().unwrap_or_else(PoisonError::into_inner);
        let reply = replies.pop_front().ok_or_else(|| {
            let had = nth - 1;
            Failure::new(
                "script-ended",
                format!("the script had {had} replies, and the model is asked again"),
            )
        })?;
        let at = input
            .turns
            .last()
            .map_or_else(|| iso_ms(0), |t| t.at.clone());
        reply.output(nth, at)
    }
}

type Answers = dyn Fn(&str, &str) -> Reply + Send + Sync;

/// A model that answers by what it is asked, for agents that are at work at
/// once: a [`Scripted`] one answers whoever asks first.
///
/// ```
/// use corbits_core::testing::{say, ScriptedBy};
///
/// let model = ScriptedBy::new(|system, said| match system {
///     "Plan the research." => say(r#"["history", "today"]"#),
///     _ => say(format!("Notes on {said}.")),
/// });
/// ```
pub struct ScriptedBy {
    answers: Box<Answers>,
    asked: std::sync::atomic::AtomicUsize,
}

impl std::fmt::Debug for ScriptedBy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ScriptedBy")
    }
}

impl ScriptedBy {
    /// Answers by the system prompt and the text of the last turn.
    pub fn new(answers: impl Fn(&str, &str) -> Reply + Send + Sync + 'static) -> Self {
        Self {
            answers: Box::new(answers),
            asked: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

#[async_trait::async_trait]
impl Inference for ScriptedBy {
    async fn complete(
        &self,
        input: InferenceInput,
        _: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let system = input.options.and_then(|options| options.system_prompt);
        let last = input.turns.last();
        let said = last.map(Turn::text).unwrap_or_default();
        let nth = (self.asked).fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let at = last.map_or_else(|| iso_ms(0), |turn| turn.at.clone());
        (self.answers)(&system.unwrap_or_default(), &said).output(nth, at)
    }
}

/// A clock that starts at `start` and moves with tokio's: under
/// `#[tokio::test(start_paused = true)]` a day's wait passes at once.
///
/// # Panics
///
/// When `start` is no time, `2026-03-02T09:00:00Z`.
pub fn tokio_clock(start: &str) -> Clock {
    let start = IsoTime::new(start).expect("a time");
    let start = instant_ms(&start).expect("a day of the calendar");
    let begun = tokio::time::Instant::now();
    Arc::new(move || {
        let passed = i64::try_from(begun.elapsed().as_millis()).unwrap_or(i64::MAX);
        iso_ms(start.saturating_add(passed))
    })
}

/// What an executor says of a call no tool answered.
const EXECUTORS: [&str; 4] = ["interrupted", "aborted", "port-error", "invalid-output"];

/// The id of every [`TestRun`], which is what its children's begin with.
pub(crate) const RUN: &str = "test-run";

/// When every [`TestRun`] starts.
const START: i64 = 1_767_225_600_000;

/// A run of a director alone: the test is the person, the model, the tools
/// and the clock. No store or port is behind it, and it may be used in a plain
/// `#[test]`.
///
/// What the director decides is judged and folded by the executor's own
/// code, so a command the executor would refuse fails this run alike, and
/// its log is the one an executor writes for the same story. A call that is
/// still in flight when the run ends is all that differs: an executor aborts
/// it and records that, and here nothing is.
///
/// Each `decide` is made twice, and a director that answers the second
/// otherwise panics the test. So does one that would wait in vain: that
/// starts a child, waits for an input or calls a tool it was not given. A
/// director that panics is not caught.
///
/// # Panics
///
/// Every method panics when the run is not waiting for what it brings: a
/// tool's result nobody asked for, an answer to a gate that is not open. It
/// says what the run waits for, by which method that is brought, and what
/// the director was last told:
///
/// ```should_panic
/// use corbits_core::testing::TestRun;
/// use corbits_core::{DirectorError, DirectorFn, Draft, Gate, GateAnswer, On};
///
/// fn decide(run: &mut Draft<'_>) -> Result<(), DirectorError> {
///     match run.on() {
///         On::Started => run.open_gate(Gate::approval("manager")),
///         On::Answer("manger", _) => run.complete("shipped"),
///         _ => {}
///     }
///     Ok(())
/// }
///
/// let mut run = TestRun::start(DirectorFn::new("demo/order", "1", decide), ());
/// run.answer("manager", GateAnswer::approved());
/// assert_eq!(run.output(), Ok("shipped".to_string()));
/// ```
///
/// ```text
/// the run has no output yet: the run waits for
///   - gate manager: `answer`
/// The last it was told is On::Answer("manager", answer)
/// The director decided nothing on that. If it should have: is there an arm
/// for it, with the name spelled as here? And does `decide` answer what the
/// draft holds, by `run.finish()`?
/// ```
pub struct TestRun {
    rehearsal: Rehearsal,
    now: Arc<Mutex<i64>>,
    inputs: usize,
    replies: usize,
}

impl std::fmt::Debug for TestRun {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TestRun")
            .field("events", &self.rehearsal.events)
            .finish_non_exhaustive()
    }
}

#[allow(
    clippy::missing_panics_doc,
    clippy::needless_pass_by_value,
    reason = "the type says when it panics, and a test hands over what it made"
)]
impl TestRun {
    /// A run of `director`, at 2026-01-01T00:00:00Z, through its first
    /// decision.
    #[track_caller]
    pub fn start(director: impl Director + 'static, input: impl Serialize) -> Self {
        Self::start_beside([""; 0], director, input)
    }

    /// As [`start`](Self::start), of a director that calls tools it does not
    /// carry, by these names: those its runtime is given by `.tools(..)`.
    #[track_caller]
    pub fn start_beside<T: Into<String>>(
        tools: impl IntoIterator<Item = T>,
        director: impl Director + 'static,
        input: impl Serialize,
    ) -> Self {
        let beside = tools.into_iter().map(Into::into).collect();
        let now = Arc::new(Mutex::new(START));
        let clock = now.clone();
        let clock: Clock =
            Arc::new(move || iso_ms(*clock.lock().unwrap_or_else(PoisonError::into_inner)));
        let payload = fits(written("the run's input", &input));
        let director: Arc<dyn Director> = Arc::new(director);
        // As a runtime refuses it, whose runs nobody could tell apart.
        if let Err(why) = Directors::new(vec![director.clone()]) {
            panic!("no runtime takes the director: {why}")
        }
        let started = json!({
            "directorRef": director.director_ref(),
            "directorHash": director.hash(),
            "labels": { "run.root": RUN },
            "trigger": { "type": "manual", "payload": payload },
        });
        let mut rehearsal = Rehearsal::new(director, beside, clock);
        fits(rehearsal.start(started, iso_ms(START)));
        Self {
            rehearsal,
            now,
            inputs: 0,
            replies: 0,
        }
    }

    /// Ends the test when the run did not take what it was brought, and says
    /// how the run stood.
    #[track_caller]
    fn bring(&mut self, what: &str, bring: impl FnOnce(&mut Rehearsal) -> Result<(), String>) {
        let story = self.story();
        if let Err(why) = bring(&mut self.rehearsal) {
            panic!("{what}: {why}\nNow {story}")
        }
    }

    #[track_caller]
    fn input(&mut self, kind: &str, mut data: Value) {
        self.inputs += 1;
        data["inputId"] = json!(format!("in-{}", self.inputs));
        self.push(kind, json!({ "kind": kind, "data": data }));
    }

    #[track_caller]
    fn push(&mut self, kind: &str, input: Value) {
        self.bring(kind, |rehearsal| {
            let input = NewInput::new(input).map_err(|why| why.to_string())?;
            let input = accept_input(&rehearsal.state, input.as_value().clone());
            rehearsal.input(&input.map_err(|why| why.to_string())?)
        });
    }

    /// A person sends a message.
    #[track_caller]
    pub fn send(&mut self, message: impl Into<InboundMessage>) {
        self.input("input.message", json!({ "message": message.into() }));
    }

    /// A person answers an open gate, by its id, or by the step or the tool it
    /// is of: of a step the newest, and of several calls of one tool the
    /// oldest, as [`Run::answer`](crate::Run::answer) does.
    #[track_caller]
    pub fn answer(&mut self, gate: &str, answer: GateAnswer) {
        let state = self.state();
        let named = meant(state.gates.iter(), gate).filter(|_| !was_opened(self.events(), gate));
        let gate = named.map_or(gate, |open| &open.gate.gate_id).to_owned();
        self.input("input.answer", json!({ "gateId": gate, "answer": answer }));
    }

    /// Someone gives the run a signal.
    #[track_caller]
    pub fn signal(&mut self, name: impl AsRef<str>, payload: impl Serialize) {
        let name = name.as_ref();
        let payload = fits(written("the signal's payload", &payload));
        let signal_id = format!("signal-{}", self.inputs + 1);
        let data = json!({ "signalName": name, "signalId": signal_id, "payload": payload });
        self.input("input.signal", data);
    }

    /// Someone sends the run a module's input.
    #[track_caller]
    pub fn send_input<T: Serialize>(&mut self, input: InputName<T>, data: &T) {
        let data = fits(written(&input.to_string(), data));
        self.inputs += 1;
        let sent = input.sent(&format!("in-{}", self.inputs), &data);
        self.push(&input.kind(), sent);
    }

    /// Someone cancels the run.
    #[track_caller]
    pub fn cancel(&mut self, reason: &str) {
        self.input(
            "input.cancel",
            json!({ "reason": reason, "origin": "operator" }),
        );
    }

    /// Someone stops a [`Workflow`](crate::Workflow), which undoes what it
    /// did.
    #[track_caller]
    pub fn stop(&mut self, reason: &str) {
        self.send_input(STOP, &Stop::because(reason));
    }

    #[track_caller]
    fn answers(&mut self, what: &str, asked: impl Fn(&Issued) -> bool, result: &PortResult<Value>) {
        let asked = |intent: &IntentEvent| matches!(&intent.intent().call, Call::Kernel(call) if asked(call));
        self.outcome(what, asked, result);
    }

    #[track_caller]
    fn outcome(
        &mut self,
        what: &str,
        asked: impl Fn(&IntentEvent) -> bool,
        result: &PortResult<Value>,
    ) {
        let mut flying = self.state().in_flight.iter();
        let intent = flying.find(|intent| asked(intent));
        let Some(intent) = intent.map(|intent| (**intent).clone()) else {
            panic!("the run has not asked for {what}.\nNow {}", self.story())
        };
        self.bring(&format!("the reply of {what}"), |rehearsal| {
            rehearsal.outcome(&intent, result)
        });
    }

    /// The model replies to what it was asked.
    #[track_caller]
    pub fn model_replies(&mut self, reply: impl Into<Reply>) {
        self.replies += 1;
        let asked = |issued: &Issued| matches!(issued, Issued::InferenceComplete(_));
        let reply = reply.into().output(self.replies, self.last_turn_at());
        self.answers("a model", asked, &wire(reply));
    }

    /// The time of the last turn a model was sent, which a [`Scripted`] one
    /// replies at.
    fn last_turn_at(&self) -> IsoTime {
        let state = self.state();
        let mut flying = state.in_flight.iter().map(|intent| &intent.intent().call);
        let sent = flying.find_map(|call| match call {
            Call::Kernel(issued @ Issued::InferenceComplete(_)) => {
                hydrate(state, issued, |_| None).ok()
            }
            _ => None,
        });
        let turns = sent.as_ref().and_then(|sent| sent["turns"].as_array());
        let last = turns.and_then(|turns| turns.last()?["at"].as_str());
        last.and_then(|at| IsoTime::new(at).ok())
            .unwrap_or_else(|| iso_ms(0))
    }

    /// The tool returns this. With a [`ToolName`] it is of the tool's type.
    #[track_caller]
    pub fn tool_replies<O: ToolOutput>(&mut self, tool: impl NamesTool<O> + NamesCall, output: O) {
        let output = fits(output.into_answer(Seal));
        self.tool(&tool, |id| {
            Ok(Returned {
                result: output.result(id),
            })
        });
    }

    /// The tool's function answers this failure, which is recorded as a
    /// runtime records it: a result that says so. One coded as only an
    /// executor codes it, `interrupted`, `aborted`, `port-error` or
    /// `invalid-output`, is the failure of the call itself.
    #[track_caller]
    pub fn tool_fails(&mut self, tool: impl NamesCall, failure: Failure) {
        self.tool(&tool, |id| {
            if failure.code().is_some_and(|code| EXECUTORS.contains(&code)) {
                return Err(failure);
            }
            let result = failed_result(id, failure);
            Ok(Returned { result })
        });
    }

    #[track_caller]
    fn tool(
        &mut self,
        of: &impl NamesCall,
        result: impl FnOnce(String) -> Result<Returned, Failure>,
    ) {
        let name = of.tool();
        let called = self.tool_calls().into_iter();
        let of_step = |id: &str| {
            let step = id.rsplit_once('-').map(|(step, _)| step);
            of.step()
                .is_none_or(|of| id == of || step.is_some_and(|step| is_named(step, of)))
        };
        let mut called = called.filter(|call| call.name == name && of_step(&call.id));
        let id = called.next().map(|call| call.id.clone());
        let id = id.unwrap_or_default();
        let result = result(id.clone());
        let asked = |issued: &Issued| matches!(issued, Issued::ToolsRun(asked) if asked.call.name == name && asked.call.id == id);
        let what = match of.step() {
            Some(step) => format!("tool {name} as {step}"),
            None => format!("tool {name}"),
        };
        self.answers(&what, asked, &wire(result));
    }

    /// What each call of this tool that waits for its result was given:
    /// `run.called(CHARGE)[0].cents`.
    pub fn called<A: serde::de::DeserializeOwned, O>(&self, tool: ToolName<A, O>) -> Vec<A> {
        let calls = self.tool_calls().into_iter();
        let calls = calls.filter(|call| call.name == tool.as_str());
        let read = |call: &crate::event::shapes::ToolCall| {
            let of = format!("the arguments of {tool}");
            fits(read_arguments(&of, &call.arguments))
        };
        calls.map(read).collect()
    }

    /// How the run stands, for a test that fails: a sentence that goes on
    /// from the words before it, and what to do next.
    fn story(&self) -> String {
        let (state, told) = (self.state(), &self.rehearsal.told);
        if state.is_terminal() {
            let status = state.status.status;
            let why = state.status.error.as_ref();
            let why = why.map(|why| format!(" as {why}")).unwrap_or_default();
            return format!("the run has ended, {status}{why}. The last it was told is {told}");
        }
        let waits = self.waits();
        let mut story = String::from("the run ");
        if waits.is_empty() {
            story.push_str("waits for nothing, and only a message could move it: `send`");
        } else {
            story.push_str("waits for");
            for wait in waits {
                story.push_str("\n  - ");
                story.push_str(&wait);
            }
        }
        story.push_str("\nThe last it was told is ");
        story.push_str(told);
        if self.commands().is_empty() {
            story.push_str(
                "\nThe director decided nothing on that. If it should have: is there an arm \
                 for it, with the name spelled as here? And does `decide` answer what the \
                 draft holds, by `run.finish()`?",
            );
        }
        story
    }

    /// What could move the run, each with the method that brings it.
    fn waits(&self) -> Vec<String> {
        let state = self.state();
        let mut waits = Vec::new();
        for flying in state.in_flight.iter() {
            let intent = flying.intent();
            waits.push(match &intent.call {
                Call::Kernel(Issued::ToolsRun(asked)) => {
                    let (name, id) = (&asked.call.name, &asked.call.id);
                    format!("tool {name}, called as {id}: `tool_replies` or `tool_fails`")
                }
                Call::Kernel(Issued::InferenceComplete(_)) => "a model: `model_replies`".into(),
                Call::Kernel(Issued::AccessDecide(asked)) => {
                    let action = &asked.action;
                    format!("access, for {action}: `allow` or `deny`")
                }
                Call::Kernel(_) => format!("port {}", intent.call.name()),
                Call::Module { module, op, .. } => {
                    format!("op {module}:{op}: `op_replies` or `op_fails`")
                }
            });
        }
        for open in state.gates.iter() {
            let gate = &open.gate;
            let until = gate.expires_at.as_ref();
            let until = until.map(|at| format!(", or `pass` until {at}"));
            let until = until.unwrap_or_default();
            waits.push(format!("gate {}: `answer`{until}", gate.gate_id));
        }
        for wait in &state.signals.awaited {
            let name = &wait.signal_name;
            waits.push(match name.strip_prefix("input.") {
                Some(input) if awaits_input(name) => format!("input {input}: `send_input`"),
                _ => format!("signal {name}: `signal`"),
            });
        }
        for child in state.children.values().filter(|kid| kid.status.is_none()) {
            let name = child.step_id.as_ref().unwrap_or(&child.child_run_id);
            waits.push(format!("child {name}: `child_replies` or `child_fails`"));
        }
        let timers = state.timers.iter().filter(|timer| !timer.fired);
        for timer in timers.filter(|timer| !timer.timer_id.starts_with(EXPIRE)) {
            waits.push(format!(
                "timer {}: `pass` until {}",
                timer.timer_id, timer.at
            ));
        }
        waits
    }

    /// The module's op answers this.
    #[track_caller]
    pub fn op_replies<I, O: Serialize>(&mut self, op: OpName<I, O>, output: O) {
        self.op(op, &wire(Ok(output)));
    }

    /// The module's op fails.
    #[track_caller]
    pub fn op_fails<I, O>(&mut self, op: OpName<I, O>, failure: Failure) {
        self.op(op, &PortResult::Err(failure));
    }

    #[track_caller]
    fn op<I, O>(&mut self, op: OpName<I, O>, result: &PortResult<Value>) {
        let asked = |intent: &IntentEvent| op.called_by(intent.intent());
        self.outcome(&format!("op {op}"), asked, result);
    }

    /// The child of this name completes.
    #[track_caller]
    pub fn child_replies(&mut self, child: &str, output: impl Serialize) {
        let output = fits(as_ref("the child's output", &output));
        self.child(
            child,
            |end| end.output = Some(output),
            ChildStatus::Completed,
        );
    }

    /// The child of this name fails.
    #[track_caller]
    pub fn child_fails(&mut self, child: &str, failure: Failure) {
        self.child(child, |end| end.error = Some(failure), ChildStatus::Failed);
    }

    /// The child of this name was cancelled.
    #[track_caller]
    pub fn child_cancelled(&mut self, child: &str) {
        self.child(child, |_| {}, ChildStatus::Cancelled);
    }

    #[track_caller]
    fn child(&mut self, name: &str, set: impl FnOnce(&mut ChildEnd), status: ChildStatus) {
        let mut children = self.state().children.iter();
        let found = children.find(|(_, view)| {
            let step = view.step_id.as_deref();
            view.status.is_none() && step.is_some_and(|step| is_named(step, name))
        });
        let Some(id) = found.map(|(id, _)| id.clone()) else {
            panic!("the run has no child {name} at work.\nNow {}", self.story())
        };
        let mut end: ChildEnd =
            serde_json::from_value(json!({ "status": status })).expect("an end");
        set(&mut end);
        self.bring(&format!("the end of child {name}"), |rehearsal| {
            rehearsal.input(&child_ended(&id, &end))
        });
    }

    /// The tool calls that wait for their result.
    pub fn tool_calls(&self) -> Vec<&crate::event::shapes::ToolCall> {
        let flying = self.rehearsal.state.in_flight.iter();
        let called = flying.filter_map(|i| match &i.intent().call {
            Call::Kernel(Issued::ToolsRun(asked)) => Some(&asked.call),
            _ => None,
        });
        called.collect()
    }

    /// What the run completed with, read as [`Run::output`](crate::Run::output)
    /// reads it.
    ///
    /// # Errors
    ///
    /// Why it did not: its own failure, or `cancelled`.
    #[track_caller]
    pub fn output<T: serde::de::DeserializeOwned>(&self) -> Result<T, Failure> {
        assert!(
            self.state().is_terminal(),
            "the run has no output yet: {}",
            self.story()
        );
        let report = self.report();
        if let Some(why) = report.error {
            return Err(why);
        }
        if report.status == RunStatus::Cancelled {
            return Err(Failure::new("cancelled", "the run was cancelled"));
        }
        let output = report.output.unwrap_or_default();
        match read_text("the run's output", &output) {
            Ok(output) => Ok(output),
            Err(why) => panic!("{why}\nIt is {output}"),
        }
    }

    /// Time passes: every timer due by then fires, the earliest first, each
    /// at its own time.
    #[track_caller]
    pub fn pass(&mut self, time: std::time::Duration) {
        let now = || *self.now.lock().unwrap_or_else(PoisonError::into_inner);
        let until = now().saturating_add(i64::try_from(time.as_millis()).unwrap_or(i64::MAX));
        while !self.state().is_terminal() {
            let pending = self.state().timers.iter().filter(|timer| !timer.fired);
            let due = pending.filter_map(|t| Some((instant_ms(&t.at)?, t.timer_id.clone())));
            let due = due.filter(|(at, _)| *at <= until).min_by_key(|(at, _)| *at);
            let Some((at, timer)) = due else { break };
            self.set_now(at);
            self.bring(&format!("timer {timer}"), |rehearsal| {
                rehearsal.input(&timer_input(&timer))
            });
        }
        self.set_now(until);
    }

    fn set_now(&self, at: i64) {
        let mut now = self.now.lock().unwrap_or_else(PoisonError::into_inner);
        *now = at.max(*now);
    }

    /// Whether the run waits for nothing that could still come but a
    /// message or a cancel: an agent between two messages, or a director
    /// that lacks an arm.
    pub fn is_stuck(&self) -> bool {
        let state = self.state();
        !state.is_terminal()
            && state.in_flight.is_empty()
            && state.gates.is_empty()
            && state.timers.iter().all(|timer| timer.fired)
            && state.children.values().all(|child| child.status.is_some())
            && state.signals.awaited.is_empty()
    }

    /// The message the run asked to send is delivered.
    #[track_caller]
    pub fn message_sent(&mut self) {
        let asked = |issued: &Issued| matches!(issued, Issued::MessagingSend(_));
        let sent = json!({ "receipt": { "messageId": "m-1", "status": "delivered" } });
        self.answers("messaging", asked, &PortResult::Ok(sent));
    }

    /// Access allows the tool call it was asked about, as a runtime that is
    /// given no policy allows all.
    #[track_caller]
    pub fn allow(&mut self) {
        let asked = |issued: &Issued| matches!(issued, Issued::AccessDecide(_));
        let allowed = PortResult::Ok(json!({
            "decision": "allow",
            "matched": [{ "grantId": "allow-all" }],
        }));
        self.answers("access", asked, &allowed);
    }

    /// Access denies the tool call it was asked about.
    #[track_caller]
    pub fn deny(&mut self, reason: &str) {
        let asked = |issued: &Issued| matches!(issued, Issued::AccessDecide(_));
        let denied = PortResult::Ok(json!({ "decision": "deny", "reason": reason }));
        self.answers("access", asked, &denied);
    }

    /// What the run asked of its ports and has no answer to yet, such as
    /// `tools.run`.
    pub fn asked(&self) -> Vec<String> {
        let flying = self.rehearsal.state.in_flight.iter();
        flying
            .map(|i| i.intent().call.name().into_owned())
            .collect()
    }

    /// The state the log folds to.
    pub fn state(&self) -> &RunState {
        &self.rehearsal.state
    }

    /// The log.
    pub fn events(&self) -> &[Event] {
        &self.rehearsal.events
    }

    /// What the director decided last.
    pub fn commands(&self) -> &[Command] {
        &self.rehearsal.commands
    }

    /// The run as its caller reads it.
    pub fn report(&self) -> RunReport {
        run_report_in_words(self.state(), &[self.state()], false)
    }
}

/// What a test names a tool by, with what it answers: its [`ToolName`], its
/// name, or `SHIP.at("ship-2")`, the call of one step.
pub trait NamesTool<O> {}

impl<A, O> NamesTool<O> for ToolName<A, O> {}
impl<O> NamesTool<O> for &'static str {}
impl<A, O> NamesTool<O> for AtStep<A, O> {}

/// What a test names a call by.
pub trait NamesCall {
    #[doc(hidden)]
    fn tool(&self) -> &'static str;

    #[doc(hidden)]
    fn step(&self) -> Option<&str> {
        None
    }
}

impl<A, O> NamesCall for ToolName<A, O> {
    fn tool(&self) -> &'static str {
        self.as_str()
    }
}

impl NamesCall for &'static str {
    fn tool(&self) -> &'static str {
        self
    }
}

/// A tool as one step of a workflow calls it: see [`ToolName::at`].
#[derive(Debug)]
pub struct AtStep<A, O>(ToolName<A, O>, String);

impl<A, O> NamesCall for AtStep<A, O> {
    fn tool(&self) -> &'static str {
        self.0.as_str()
    }

    fn step(&self) -> Option<&str> {
        Some(&self.1)
    }
}

impl<A, O> ToolName<A, O> {
    /// The tool as this step of a workflow, or the call of this id, calls it,
    /// for a test that answers one of several calls.
    pub fn at(self, step: impl Into<String>) -> AtStep<A, O> {
        AtStep(self, step.into())
    }
}

fn wire<T: Serialize>(result: Result<T, Failure>) -> PortResult<Value> {
    match result {
        Ok(output) => PortResult::Ok(serde_json::to_value(output).expect("an output is JSON")),
        Err(failure) => PortResult::Err(failure),
    }
}

#[track_caller]
fn fits<T, E: std::fmt::Display>(result: Result<T, E>) -> T {
    match result {
        Ok(value) => value,
        Err(why) => panic!("{why}"),
    }
}
