//! What a director writes its decisions into.

mod gate;
mod on;

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::arguments::Arguments;
use crate::director::{apply_decision, Cause, Command, Director, DirectorError};
use crate::event::classed::Received;
use crate::event::decision::{
    ChildCancelRequested, ChildSpawned, GateRef, SignalWait, TimerRef, TimerSet, TurnAppended,
    UsageRecorded,
};
use crate::event::port::{InferenceIssued, ToolsRunInput};
use crate::event::shapes::{Ref, ToolCall, Turn};
use crate::event::text::NonEmpty;
use crate::event::{
    Answer, Call, Decision, Failure, Id, Input, Intent, IsoTime, Issued, Name, Outcome, PortResult,
    Recorded,
};
use crate::ids::child_run_id;
use crate::modules::{record_in, EventName, InputName, Module, OpName, OpReply, StateName};
use crate::names::{ChildReply, SignalName, SignalReply, StepName, ToolName, ToolReply};
use crate::state::views::GateView;
use crate::state::RunState;
use crate::time::{instant_ms, iso_ms};
use crate::transition::timer_input_id;
use crate::values::{as_ref, read, ValueError};

pub use gate::Gate;
pub use on::On;

/// The timer that closes a gate is named for it.
pub(crate) const EXPIRE: &str = "expire-";

/// A timer's id is spent once it fired, so one set again under its name has
/// another: `renew`, then `renew__2`.
fn timer_name(id: &str) -> &str {
    match id.rsplit_once("__") {
        Some((name, nth)) if !name.is_empty() && nth.parse::<u32>().is_ok() => name,
        _ => id,
    }
}

/// The commands of one `decide`, collected in order, and the state as it
/// will be once they are recorded.
///
/// It only writes commands: the executor judges them as it does any other,
/// and refuses the same ones. It reads no clock and mints no random id, so
/// a director built on it stays a pure function: "now" is the time of the
/// cause. What cannot be written, such as an id of a wrong form, is told by
/// [`finish`](Self::finish) as the error of the whole `decide`.
#[derive(Debug)]
#[must_use = "a draft decides nothing until it is finished"]
pub struct Draft<'a> {
    cause: &'a Cause,
    began: &'a RunState,
    state: RunState,
    commands: Vec<Command>,
    error: Option<DirectorError>,
    modules: Modules<'a>,
}

/// The modules of the director that decides, as far as the draft was told.
struct Modules<'a>(&'a [Arc<dyn Module>]);

impl fmt::Debug for Modules<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = self.0.iter().map(|module| module.spec().name());
        f.debug_list().entries(names).finish()
    }
}

impl<'a> Draft<'a> {
    /// An empty draft on `cause`. A director of your own that has modules
    /// gives them too: see [`with_modules`](Self::with_modules).
    pub fn new(state: &'a RunState, cause: &'a Cause) -> Self {
        let mut draft = Self {
            cause,
            began: state,
            state: state.clone(),
            commands: Vec::new(),
            error: None,
            modules: Modules(&[]),
        };
        // The kernel ends the wait for a signal as it takes one. An input is
        // its module's, so the end of that wait is the director's to write.
        if let Some(Received::Module(input)) = cause.input() {
            draft.abandon(&format!("input.{}:{}", input.module, input.name));
        }
        draft
    }

    /// The draft of a director that has these modules, which a
    /// [`DirectorFn`](crate::DirectorFn) gives by itself: what is
    /// [recorded](Self::record) of one is in its state at once, and without
    /// them from the next decision on.
    ///
    /// ```
    /// # use corbits_core::director::{Cause, Command, Director, DirectorError};
    /// # use corbits_core::{state::RunState, Draft};
    /// fn decide(
    ///     director: &impl Director,
    ///     state: &RunState,
    ///     cause: &Cause,
    /// ) -> Result<Vec<Command>, DirectorError> {
    ///     let mut run = Draft::new(state, cause).with_modules(director.modules());
    ///     // ..
    ///     run.finish()
    /// }
    /// ```
    pub fn with_modules(self, modules: &'a [Arc<dyn Module>]) -> Self {
        let modules = Modules(modules);
        Self { modules, ..self }
    }

    /// What is decided on.
    pub fn on(&self) -> On<'a> {
        if let Some((intent, outcome)) = self.cause.outcome() {
            return Self::answered(intent, outcome);
        }
        match self.cause.input() {
            None => On::Started,
            Some(Received::Module(input)) => On::ModuleInput(input),
            Some(Received::Kernel(input)) => match input {
                Input::Message(input) => On::Message(input),
                Input::Signal(input) => {
                    let reply = SignalReply {
                        name: &input.signal_name,
                        correlation_id: input.correlation_id.as_deref(),
                        payload: &input.payload,
                    };
                    On::Signal(&input.signal_name, reply)
                }
                Input::Answer(input) => On::Answer(&input.gate_id, &input.answer),
                Input::Timer(input) => {
                    let name = timer_name(&input.timer_id);
                    match name.strip_prefix(EXPIRE) {
                        Some(gate) => On::Expired(gate),
                        None => On::Timer(name),
                    }
                }
                Input::ChildEnded(input) => {
                    let id = &input.child_run_id;
                    let child = self.began.children.get(id);
                    let name = child.and_then(|child| child.step_id.as_deref());
                    let name = name.unwrap_or(id);
                    let end = &input.end;
                    On::ChildReply(name, ChildReply { name, end })
                }
                // A refused input is recorded and never decided on.
                Input::Cancel(_) | Input::Refused(_) => On::Cancelled,
            },
        }
    }

    fn answered(intent: &'a Intent, outcome: &'a Outcome) -> On<'a> {
        let answer = match &outcome.answer {
            Answer::Module { result, .. } => return On::OpReply(OpReply { intent, result }),
            Answer::Kernel(answer) => answer.result(),
        };
        match (&intent.call, answer) {
            (
                Call::Kernel(Issued::InferenceComplete(_)),
                PortResult::Ok(Recorded::InferenceComplete(output)),
            ) => On::ModelReply(Ok(output)),
            (Call::Kernel(Issued::InferenceComplete(_)), PortResult::Err(failure)) => {
                On::ModelReply(Err(failure.clone()))
            }
            (Call::Kernel(Issued::ToolsRun(asked)), answer) => {
                let result = match answer {
                    PortResult::Ok(Recorded::ToolsRun(output)) => Ok(&output.result),
                    PortResult::Ok(_) => return On::Outcome(intent, outcome),
                    PortResult::Err(failure) => Err(failure),
                };
                let call = &asked.call;
                On::ToolReply(&call.name, ToolReply { call, result })
            }
            _ => On::Outcome(intent, outcome),
        }
    }

    /// The run as it will be once what is drafted so far is recorded. What
    /// is only asked for, such as a tool's call, is not in it before that:
    /// see [`in_flight`](Self::in_flight).
    pub fn state(&self) -> &RunState {
        &self.state
    }

    /// The run's input, as the type it is read as: see [`RunState::input`].
    ///
    /// # Errors
    ///
    /// Why the input is no `T`.
    pub fn input<T: DeserializeOwned>(&self) -> Result<T, ValueError> {
        self.state.input()
    }

    /// When the cause was recorded: the only "now" a director has.
    pub fn now(&self) -> &'a IsoTime {
        self.cause.at()
    }

    /// `wait` from [`now`](Self::now).
    pub fn after(&self, wait: Duration) -> IsoTime {
        let wait = i64::try_from(wait.as_millis()).unwrap_or(i64::MAX);
        let now = instant_ms(self.now()).unwrap_or_default();
        iso_ms(now.saturating_add(wait))
    }

    fn run_id(&self) -> &str {
        self.state.status.run_id.as_deref().unwrap_or_default()
    }

    /// The `head` of the state decided on, for an id that is new to the run.
    pub fn head(&self) -> u64 {
        self.began.head
    }

    /// How many calls of tools, models and ops wait for an answer, those of
    /// this draft included.
    pub fn in_flight(&self) -> usize {
        let calls = |c: &&Command| matches!(c, Command::Issue { .. } | Command::ModuleCall { .. });
        self.state.in_flight.len() + self.commands.iter().filter(calls).count()
    }

    /// Whether what is drafted ends the run.
    pub fn has_ended(&self) -> bool {
        (self.commands.iter()).any(|c| matches!(c, Command::Complete { .. } | Command::Fail { .. }))
    }

    /// What is drafted so far.
    pub fn commands(&self) -> &[Command] {
        &self.commands
    }

    /// Adds a command as it is: for what no method here writes.
    ///
    /// Nothing can follow the end of a run, and a run that is being
    /// cancelled begins nothing: either is the error of the whole draft.
    pub fn push(&mut self, command: Command) {
        if self.has_ended() {
            let what = match &command {
                Command::Append(decision) => decision.kind(),
                _ => "a command",
            };
            return self.wrong(format!("{what} is drafted after the end of the run"));
        }
        if matches!(self.on(), On::Cancelled) && !command.appends() {
            return self.wrong(
                "a run that is being cancelled can call nothing, record nothing of a module, \
                 and neither complete nor fail: to undo what it did, end it by a signal of \
                 your own",
            );
        }
        if let Command::Append(decision) = &command {
            apply_decision(&mut self.state, decision.clone(), self.cause.at());
        }
        self.commands.push(command);
    }

    /// Records a decision.
    pub fn append(&mut self, decision: Decision) {
        self.push(Command::Append(decision));
    }

    fn wrong(&mut self, why: impl Into<DirectorError>) {
        self.error.get_or_insert(why.into());
    }

    fn id(&mut self, what: &str, name: &str) -> Option<Id> {
        match Id::new(name) {
            Ok(id) => Some(id),
            Err(why) => {
                self.wrong(format!("{what} {name:?}: {why}"));
                None
            }
        }
    }

    /// Ends the run with this output.
    pub fn complete(&mut self, output: impl Serialize) {
        if let Some(output) = self.held("the run's output", &output) {
            let output = Some(output);
            self.push(Command::Complete { output });
        }
    }

    /// Keeps a value for a later decision, which reads it by
    /// [`kept`](Self::kept): the state holds no answer of a tool once it was
    /// decided on. A child's it does hold, as the
    /// [`output`](crate::state::ChildView::output) of its view.
    ///
    /// A step is kept once in a run, as the log has it: it is recorded as one
    /// that completed with the value, and to keep it again is the error of
    /// the whole draft. What changes as the run goes on is the state of a
    /// module: see [`record`](Self::record).
    pub fn keep<T: Serialize>(&mut self, step: StepName<T>, value: &T) {
        if self.state.steps.contains_key(step.as_str()) {
            let step = step.as_str();
            return self.wrong(format!(
                "step {step:?} is kept already, and a step is kept once: keep the new value \
                 under another StepName, or record what changes as an event of a module"
            ));
        }
        match step.record(value) {
            Ok(decisions) => decisions.into_iter().for_each(|d| self.append(d)),
            Err(why) => self.wrong(why),
        }
    }

    /// What was kept under `step`, by this draft or an earlier decision.
    ///
    /// # Errors
    ///
    /// When nothing is yet, or something else is.
    pub fn kept<T: DeserializeOwned>(&self, step: StepName<T>) -> Result<T, ValueError> {
        self.state.kept(step)
    }

    /// Records an event of a module the director declares.
    /// [`state`](Self::state) and [`module_state`](Self::module_state) have
    /// it at once.
    pub fn record<T: Serialize>(&mut self, event: EventName<T>, data: &T) {
        match event.recorded(data) {
            Ok((module, name, data)) => {
                let command = Command::ModuleEvent { module, name, data };
                self.fold(&command);
                self.push(command);
            }
            Err(why) => self.wrong(why),
        }
    }

    /// Has the state of its module hold what a command records, as it will
    /// once it is in the log.
    fn fold(&mut self, command: &Command) {
        let Command::ModuleEvent { module, name, data } = command else {
            return;
        };
        let mut held = self.modules.0.iter();
        if let Some(held) = held.find(|held| held.spec().name() == module) {
            if let Err(why) = record_in(&mut self.state, held.as_ref(), name, data) {
                self.wrong(why);
            }
        }
    }

    /// Calls an op of a module. Its effect is made once for this call,
    /// however often the call is recovered.
    pub fn call_op<I: Serialize, O>(&mut self, op: OpName<I, O>, input: &I) {
        self.op(op, None, input);
    }

    /// Calls an op whose effect this run makes once, however often it comes
    /// here: calls of one `key` in one run share it, and no other run does.
    pub fn call_op_once<I: Serialize, O>(&mut self, key: &str, op: OpName<I, O>, input: &I) {
        let key = format!("{}/{key}", self.run_id());
        self.op(op, Some(key), input);
    }

    /// Calls an op under a key that is every run's: the first call of it, of
    /// this run or another, makes the effect, and the others share it.
    pub fn call_op_keyed<I: Serialize, O>(
        &mut self,
        key: impl Into<String>,
        op: OpName<I, O>,
        input: &I,
    ) {
        self.op(op, Some(key.into()), input);
    }

    fn op<I: Serialize, O>(&mut self, op: OpName<I, O>, key: Option<String>, input: &I) {
        match op.input(input) {
            Ok(input) => self.push(Command::ModuleCall {
                module: op.module().into(),
                op: op.as_str().into(),
                input,
                key,
                intent_id: None,
            }),
            Err(why) => self.wrong(why),
        }
    }

    fn held(&mut self, of: &str, value: &impl Serialize) -> Option<Ref> {
        as_ref(of, value).map_err(|why| self.wrong(why)).ok()
    }

    /// Ends the run as failed.
    pub fn fail(&mut self, error: Failure) {
        self.push(Command::Fail { error });
    }

    /// Adds a turn to the conversation.
    pub fn turn(&mut self, turn: Turn) {
        self.append(Decision::TurnAppended(TurnAppended { turn }));
    }

    /// Asks a model for the next turn of the conversation, every turn
    /// drafted so far included. A `conversation` count set on `ask` is kept.
    /// [`On::ModelReply`] says what it replied.
    ///
    /// A process that died during the call leaves the failure `interrupted`:
    /// nobody knows whether it had its effect. Ask again if a second one does
    /// no harm: `Err(why) if why.is_interrupted() => run.infer(..)`.
    pub fn infer(&mut self, mut ask: InferenceIssued) {
        let said = self.state.conversation.len() as u64;
        ask.conversation.get_or_insert(said);
        let asks = |c: &&Command| {
            let Command::Issue { input, .. } = c else {
                return false;
            };
            matches!(input, Issued::InferenceComplete(_))
        };
        let id = match self.commands.iter().filter(asks).count() {
            0 => format!("infer-{}", self.began.head),
            nth => format!("infer-{}-{nth}", self.began.head),
        };
        if let Some(intent_id) = self.id("inference", &id) {
            self.push(Command::Issue {
                input: Issued::InferenceComplete(ask),
                intent_id: Some(intent_id),
            });
        }
    }

    /// Calls the tool these are the arguments of: `run.call(charge { cents })`.
    /// [`On::ToolReply`] says what it returned.
    ///
    /// A process that died during the call leaves the failure `interrupted`:
    /// nobody knows whether it had its effect. Ask again if a second one does
    /// no harm: `Err(why) if why.is_interrupted() => run.call(..)`.
    #[allow(clippy::needless_pass_by_value)] // As a call of the tool reads.
    pub fn call<A: Arguments>(&mut self, arguments: A) {
        self.call_tool(A::TOOL, &arguments);
    }

    /// Calls a tool by its name. [`On::ToolReply`] says what it returned.
    pub fn call_tool<A: Serialize, O>(&mut self, tool: ToolName<A, O>, arguments: &A) {
        let nth = self.commands.len();
        let call = format!("{tool}-{}-{nth}", self.began.head);
        let intent_id = Id::new(call.as_str()).ok();
        self.tool(call, intent_id, tool, arguments);
    }

    /// Calls a tool under a call id of your own, which a run uses once: for
    /// two calls of one tool at a time, told apart by [`ToolReply::call`].
    pub fn call_tool_as<A: Serialize, O>(
        &mut self,
        call: &str,
        tool: ToolName<A, O>,
        arguments: &A,
    ) {
        if let Some(intent_id) = self.id("tool call", call) {
            self.tool(call.into(), Some(intent_id), tool, arguments);
        }
    }

    fn tool<A: Serialize, O>(
        &mut self,
        id: String,
        intent_id: Option<Id>,
        tool: ToolName<A, O>,
        arguments: &A,
    ) {
        let arguments = match tool.arguments(arguments) {
            Ok(arguments) => arguments,
            Err(why) => return self.wrong(why),
        };
        let call = ToolCall {
            id,
            name: tool.as_str().into(),
            arguments,
        };
        self.push(Command::Issue {
            input: Issued::ToolsRun(ToolsRunInput {
                call,
                grants: Vec::new(),
            }),
            intent_id,
        });
    }

    /// Asks a person, and sets the timer of a gate that expires.
    pub fn open_gate(&mut self, gate: Gate) {
        let mut opened = match gate.opened {
            Ok(opened) => opened,
            Err(why) => return self.wrong(why),
        };
        if let Some(wait) = gate.expires_after {
            let at = self.after(wait);
            let timer = format!("{EXPIRE}{}", opened.gate_id);
            let Some(timer_id) = self.timer_id(&timer) else {
                return;
            };
            opened.expires_at = Some(at.clone());
            self.append(Decision::GateOpened(opened));
            self.append(Decision::TimerSet(TimerSet { timer_id, at }));
        } else {
            self.append(Decision::GateOpened(opened));
        }
    }

    /// Closes a gate, and the timer it expires by. `None`, and nothing is
    /// drafted, when it is not open.
    pub fn close_gate(&mut self, gate: &str) -> Option<GateView> {
        let open = self.state.gates.iter().find(|g| *g.gate.gate_id == *gate);
        let open = open.cloned()?;
        let gate_id = open.gate.gate_id.clone();
        self.append(Decision::GateCleared(GateRef { gate_id }));
        self.clear_timer(&format!("{EXPIRE}{gate}"));
        Some(open)
    }

    /// The id a timer of this name has now: another once one fired.
    fn timer_id(&mut self, name: &str) -> Option<Id> {
        if timer_name(name) != name {
            self.wrong(format!(
                "timer {name:?}: a name cannot end in __ and a number"
            ));
            return None;
        }
        let nth = |nth: u32| match nth {
            1 => name.to_string(),
            nth => format!("{name}__{nth}"),
        };
        let spent = |id: &String| {
            Id::new(id.as_str()).is_ok_and(|id| self.state.input_ids.has(&timer_input_id(&id)))
        };
        let id = (1..=u32::MAX).map(nth).find(|id| !spent(id))?;
        self.id("timer", &id)
    }

    /// Sets a timer that is due `wait` from [`now`](Self::now), and is set
    /// anew when it is pending. [`On::Timer`] says its name, however often
    /// it was set.
    pub fn set_timer(&mut self, timer: &str, wait: Duration) {
        let at = self.after(wait);
        self.set_timer_at(timer, at);
    }

    /// Sets a timer that is due `at` a time, or at once when that is past.
    pub fn set_timer_at(&mut self, timer: &str, at: IsoTime) {
        if timer.starts_with(EXPIRE) {
            return self.wrong(format!(
                "timer {timer:?}: {EXPIRE} begins the timer of a gate"
            ));
        }
        if let Some(timer_id) = self.timer_id(timer) {
            self.append(Decision::TimerSet(TimerSet { timer_id, at }));
        }
    }

    /// Clears a timer. Nothing is drafted for one that fired or was never
    /// set, which has nothing left to stop.
    pub fn clear_timer(&mut self, timer: &str) {
        let mut timers = self.state.timers.iter();
        let pending = timers.find(|held| !held.fired && timer_name(&held.timer_id) == timer);
        if let Some(timer_id) = pending.map(|held| held.timer_id.clone()) {
            self.append(Decision::TimerCleared(TimerRef { timer_id }));
        }
    }

    /// Starts a run of `director` under this one. `child` names it within
    /// this run, once: [`On::ChildReply`] says it. The parent is given the
    /// director too, by [`DirectorFn::child`](crate::DirectorFn::child) or in
    /// [`Director::directors`].
    pub fn start_child(&mut self, child: &str, director: &impl Director, input: impl Serialize) {
        let (reference, hash) = (director.director_ref(), director.hash());
        let director = Name::new(reference).map_err(|why| self.wrong(format!("child: {why}")));
        if let (Some(name), Ok(director)) = (self.id("child", child), director) {
            if let Some(input) = self.held("the child's input", &input) {
                // The run's id makes the child's its own among all runs.
                let id = child_run_id(self.run_id(), child, 1);
                let spawned = ChildSpawned {
                    step_id: Some(name),
                    director_hash: NonEmpty::new(hash).ok(),
                    ..ChildSpawned::new(id, director, input)
                };
                self.append(Decision::ChildSpawned(spawned));
            }
        }
    }

    /// Asks the child of this name to stop. It ends as `child-cancelled`,
    /// which [`On::ChildReply`] says. Nothing is drafted for one that ended,
    /// and one that was never started is the error of the whole draft.
    pub fn stop_child(&mut self, child: &str) {
        let children = self.state.children.values();
        let mut children = children.filter(|held| held.step_id.as_deref() == Some(child));
        if children.clone().next().is_none() {
            return self.wrong(format!("child {child:?} is stopped, and was never started"));
        }
        let live = children.find(|held| held.status.is_none() && !held.cancel_requested);
        if let Some(child_run_id) = live.map(|held| held.child_run_id.clone()) {
            let child = ChildCancelRequested::new(child_run_id);
            self.append(Decision::ChildCancelRequested(child));
        }
    }

    /// Waits for a signal, once: [`On::Signal`] says that it came. While it
    /// waits the run is settled, for only a caller can go on with it.
    ///
    /// One that came before it was waited for is given here, the earliest
    /// first. [`On::Signal`] told of it then, when nothing waited, and does
    /// not again. So a run that acts on a signal where it did not wait for it
    /// is given the same one here.
    ///
    /// A signal sent with a correlation id is none of these.
    ///
    /// # Errors
    ///
    /// When the one that came says no `T`.
    #[must_use = "a signal that came already is told here and nowhere else"]
    pub fn await_signal<T: DeserializeOwned>(
        &mut self,
        signal: SignalName<T>,
    ) -> Result<Option<T>, ValueError> {
        let unmatched = &self.state.signals.unmatched;
        let came = unmatched
            .iter()
            .find(|held| held.signal_name == signal.as_str() && held.correlation_id.is_none());
        let came = came.cloned();
        let wait = SignalWait::new(signal.as_str().into());
        self.append(Decision::SignalAwaited(wait));
        let of = format!("signal {}", signal.as_str());
        came.map(|held| read(&of, &held.payload)).transpose()
    }

    /// Waits for a signal no more, as when a timer came first: until then the
    /// run says that it waits for it, whatever else it does. Nothing is
    /// drafted when it does not wait.
    pub fn abandon_signal<T>(&mut self, signal: SignalName<T>) {
        self.abandon(signal.as_str());
    }

    /// Waits for an input of a module, once: [`On::ModuleInput`] says that it
    /// came. While it waits the run is settled, for only a caller can go on
    /// with it, a timer or not. Nothing is drafted when it waits already.
    ///
    /// The run is told of every input, waited for or not. One that came
    /// before is not given again: what the module's state keeps of it is read
    /// by [`module_state`](Self::module_state).
    pub fn await_input<T>(&mut self, input: InputName<T>) {
        let kind = input.kind();
        if self.waits_for(&kind).is_none() {
            self.append(Decision::SignalAwaited(SignalWait::new(kind)));
        }
    }

    /// Waits for an input of a module no more: as
    /// [`abandon_signal`](Self::abandon_signal).
    pub fn abandon_input<T>(&mut self, input: InputName<T>) {
        self.abandon(&input.kind());
    }

    /// The run's own wait for a signal, or an input, of this name.
    fn waits_for(&self, name: &str) -> Option<SignalWait> {
        let own = SignalWait::new(name.into());
        self.state.signals.awaited.contains(&own).then_some(own)
    }

    fn abandon(&mut self, name: &str) {
        if let Some(wait) = self.waits_for(name) {
            self.append(Decision::SignalAbandoned(wait));
        }
    }

    /// The state a module of the director keeps of the run, with what this
    /// draft [recorded](Self::record). It is the module's first state until
    /// something of the module's is recorded.
    ///
    /// # Errors
    ///
    /// When the director declares no such module, or it is of a version of
    /// the module that is not read here.
    pub fn module_state<S: DeserializeOwned>(&self, of: StateName<S>) -> Result<S, ValueError> {
        self.state.module_state(of)
    }

    /// What a model spent, unless the director recorded it itself.
    fn usage(&mut self) {
        let Some((intent, outcome)) = self.cause.outcome() else {
            return;
        };
        let (Call::Kernel(Issued::InferenceComplete(asked)), Answer::Kernel(answer)) =
            (&intent.call, &outcome.answer)
        else {
            return;
        };
        let PortResult::Ok(Recorded::InferenceComplete(output)) = answer.result() else {
            return;
        };
        let recorded = |c: &Command| matches!(c, Command::Append(Decision::UsageRecorded(_)));
        if self.commands.iter().any(recorded) {
            return;
        }
        let usage = Decision::UsageRecorded(UsageRecorded {
            usage: output.usage,
            source: (output.served.clone()).unwrap_or_else(|| asked.source.clone()),
        });
        let ends = |c: &Command| matches!(c, Command::Complete { .. } | Command::Fail { .. });
        let last = self.commands.iter().position(ends);
        let last = last.unwrap_or(self.commands.len());
        self.commands.insert(last, Command::Append(usage));
    }

    /// What `decide` answers. An empty draft waits for the next cause. What a
    /// model's reply cost is recorded here, unless the draft has it.
    ///
    /// # Errors
    ///
    /// The first thing that could not be written.
    pub fn finish(mut self) -> Result<Vec<Command>, DirectorError> {
        self.usage();
        self.error.map_or(Ok(self.commands), Err)
    }
}
