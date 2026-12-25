//! Where any run stands, for whoever looks after it: read from its log and
//! its lease, with none of its code.

use std::collections::HashMap;
use std::fmt;
use std::time::Duration;

use crate::event::{
    Answer, Call, Decision, Event, Failure, Id, Input, IsoTime, Issued, Outcome, Payload,
};
use crate::parked::gate_now;
use crate::parked_words::{is_parking, misfit_at};
use crate::ports::Holder;
use crate::report::{run_report, WaitingOn};
use crate::state::{fold, RunState, RunStatus, StepPhase, StepView};
use crate::time::instant_ms;
use crate::workflow::{self, undo_id, Misfit, Phase, Reading};

/// What a run waits for at one of its steps.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum WaitsFor {
    /// A tool's answer, by the tool's name.
    Tool(String),
    /// A model's reply.
    Model,
    /// The answer of any other port, or of a module's op, by its name.
    Op(String),
    /// A run it started.
    Child(Id),
    /// A person, at this gate.
    Person(Id),
    /// A message.
    Message,
    /// A signal or an input of a module, by its name.
    Signal(String),
    /// A time.
    Until(IsoTime),
    /// What the log alone does not tell.
    Other,
}

impl fmt::Display for WaitsFor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tool(name) => write!(f, "tool {name}"),
            Self::Model => f.write_str("the model"),
            Self::Op(name) => f.write_str(name),
            Self::Child(run_id) => write!(f, "run {run_id}"),
            Self::Person(_) => f.write_str("a person"),
            Self::Message => f.write_str("a message"),
            Self::Signal(name) => write!(f, "signal {name}"),
            Self::Until(at) => write!(f, "{}", at.as_str()),
            Self::Other => f.write_str("another step"),
        }
    }
}

/// One thing a run waits for.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct Waiting {
    /// The step's id. A director without steps has none: then it is the id
    /// of what it asked for, or empty where that has no id.
    pub step: String,
    /// What it waits for now.
    pub on: WaitsFor,
    /// When the step was first begun, and not its last attempt.
    pub since: IsoTime,
    /// Which attempt it is on, from 1.
    pub attempt: u64,
    /// Why the attempt before this one failed.
    pub last_error: Option<Failure>,
    /// The tool whose call it asks a person about, where it does.
    pub tool: Option<String>,
}

/// Why a run failed, or is being undone, and at which step.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct FailedAt {
    /// The step that failed with this very error: none where what decides the
    /// run made the error itself.
    pub step: Option<String>,
    /// Why the run failed.
    pub error: Failure,
    /// The steps whose effect stands though it was to be undone, once the run
    /// ended: what is left to do by hand.
    pub not_undone: Vec<NotUndone>,
}

impl FailedAt {
    /// The failure alone, with nothing of what is left.
    fn alone(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.step {
            Some(step) => write!(f, "failed at step {step}: {}", self.error),
            None => write!(f, "failed: {}", self.error),
        }
    }
}

impl fmt::Display for FailedAt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.alone(f)?;
        match &*self.not_undone {
            [] => Ok(()),
            left => write!(f, "; not undone: {}", listed(left)),
        }
    }
}

/// A step whose effect stands though it was to be undone.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct NotUndone {
    /// The step.
    pub step: String,
    /// Why its undo failed, where one was tried.
    pub why: Option<Failure>,
}

impl fmt::Display for NotUndone {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.step)?;
        match &self.why {
            Some(why) => write!(f, " ({why})"),
            None => Ok(()),
        }
    }
}

/// The error of a run that ended with undos not made names their steps. Here it
/// says of each why, which the log has at the undo.
pub(crate) fn say_why_not_undone(state: &RunState, error: &mut Failure) {
    if error.code() != Some(workflow::NOT_UNDONE) {
        return;
    }
    let Some((why, steps)) = error.message.rsplit_once("; not undone: ") else {
        return;
    };
    let steps: Vec<String> = steps.split(", ").map(Into::into).collect();
    let left = listed(&not_undone(state, &steps));
    error.message = format!("{why}; not undone: {left}");
}

fn listed(left: &[NotUndone]) -> String {
    let left: Vec<String> = left.iter().map(ToString::to_string).collect();
    left.join(", ")
}

impl std::error::Error for FailedAt {}

impl FailedAt {
    /// Why the run of this log failed, which it did with `error`.
    pub(crate) fn of(log: &[Event], error: &Failure) -> Self {
        let failed = Standing::of(log).ok().and_then(|run| run.failed_at);
        failed.unwrap_or_else(|| Self {
            step: None,
            error: error.clone(),
            not_undone: Vec::new(),
        })
    }
}

/// Where a run stands, for whoever looks after it: of any director, in any
/// language. [`Run::standing`](crate::Run::standing) says it of a run, and
/// `{}` writes it for a person:
///
/// ```text
/// b-1  travel/trip  running for 4 h 5 min
///   waits at charge, attempt 2, for tool charge, 12 s; before: card-busy: try later
///   held by worker-7
/// ```
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct Standing {
    /// The run.
    pub run_id: Id,
    /// What decides it, by its ref.
    pub director: String,
    /// Under which version, by its hash: none before it was decided.
    pub hash: Option<String>,
    /// Whether it runs, or how it ended.
    pub status: RunStatus,
    /// How far it has come: a run that failed may still be undoing what it
    /// did. `None`: nobody has taken it yet.
    pub phase: Option<Phase>,
    /// What it waits for, the longest first.
    pub waiting: Vec<Waiting>,
    /// Why it failed, or is being undone, and the step that was, where one
    /// was.
    pub failed_at: Option<FailedAt>,
    /// Why it is parked: its code no longer fits it, and it waits for a person,
    /// or for the version it last went on under.
    /// [`Run::resume`](crate::Run::resume) has it tried again.
    pub parked: Option<Misfit>,
    /// The steps whose effect stands and has an undo nobody made.
    pub owed: Vec<String>,
    /// When it was started.
    pub started: IsoTime,
    /// When something last happened in it.
    pub last_event: IsoTime,
    /// When this was read.
    pub read_at: IsoTime,
    /// Who works on it.
    pub holder: Option<Holder>,
    /// How long it has had work that nobody took.
    pub unheld_for: Option<Duration>,
    /// What was sent to it and waits for a worker, by the kind of the input,
    /// `input.message` say, in the order it was sent.
    pub unheard: Vec<String>,
}

/// Whose hands a run is in, by its lease and its inbox.
#[derive(Default)]
pub(crate) struct Hands {
    pub holder: Option<Holder>,
    pub unheld_for: Option<Duration>,
    pub unheard: Vec<String>,
}

impl Standing {
    /// Where the run of this log stood at its last event: what
    /// [`Run::standing`](crate::Run::standing) says of a live one, of a log
    /// that was saved. Who works on it, and what waits for them, is no part
    /// of a log.
    ///
    /// ```
    /// use corbits_core::testing::TestRun;
    /// use corbits_core::{Failure, Flow, Gate, Workflow};
    ///
    /// async fn order(flow: Flow, item: String) -> Result<(), Failure> {
    ///     flow.ask(Gate::approval("manager")).await.map(|_| ())
    /// }
    ///
    /// let run = TestRun::start(Workflow::new("shop/order", "1", order), "lamp");
    /// let standing = corbits_core::Standing::of(run.events())?;
    /// assert_eq!(standing.waiting[0].step, "manager");
    /// # Ok::<(), Failure>(())
    /// ```
    ///
    /// # Errors
    ///
    /// `no-such-run` for a log of no events.
    pub fn of(log: &[Event]) -> Result<Self, Failure> {
        let last = log.last();
        let last = last.ok_or_else(|| Failure::new("no-such-run", "the log has no events"))?;
        Ok(Self::read(log, last, last.at.clone(), Hands::default()))
    }

    /// The same, of a log whose last event is `last`.
    pub(crate) fn read(log: &[Event], last: &Event, read_at: IsoTime, hands: Hands) -> Self {
        let state = fold(log, None);
        let status = &state.status;
        let reading = Reading::of(log).ok();
        let parked = state.gates.iter().find_map(|open| misfit_at(&open.gate));
        let parked = parked.filter(|_| !state.is_terminal());
        let phase = match (&reading, &parked) {
            _ if state.is_terminal() => Some(Phase::Ended),
            _ if status.director_hash.is_none() => None,
            (Some(reading), _) => Some(reading.phase),
            // Its gate says so where what is wrong was erased.
            (None, None) if gate_now(&state).is_none() => Some(Phase::Running),
            (None, _) => Some(Phase::Parked),
        };
        let ended = reading.as_ref().and_then(|reading| reading.error.clone());
        let error = ended.or_else(|| status.error.clone());
        // One that ended is nobody's, whatever its lease or its inbox says.
        let hands = if state.is_terminal() {
            Hands::default()
        } else {
            hands
        };
        let director = status.director_ref.as_ref();
        let mut waiting = waiting(&state, log, last);
        if hands.unheard.iter().any(|kind| kind == "input.message") {
            // It has one: it is a worker that is waited for.
            waiting.retain(|at| at.on != WaitsFor::Message || !at.step.is_empty());
        }
        let owed = reading.map(|reading| reading.owed).unwrap_or_default();
        Self {
            run_id: last.run_id.clone(),
            director: director.map(ToString::to_string).unwrap_or_default(),
            hash: status.director_hash.clone(),
            status: status.status,
            waiting,
            failed_at: error.map(|error| FailedAt {
                step: failed_step(&state, &error),
                not_undone: if state.is_terminal() {
                    not_undone(&state, &owed)
                } else {
                    Vec::new()
                },
                error,
            }),
            phase,
            parked,
            owed,
            started: log.first().unwrap_or(last).at.clone(),
            last_event: last.at.clone(),
            read_at,
            holder: hands.holder,
            unheld_for: hands.unheld_for,
            unheard: hands.unheard,
        }
    }

    /// The gate it is parked at, and since when.
    fn parked_at(&self) -> Option<&Waiting> {
        self.parked.as_ref()?;
        let at_gate = |waiting: &&Waiting| match &waiting.on {
            WaitsFor::Person(gate) => gate.as_str() == waiting.step && is_parking(gate),
            _ => false,
        };
        self.waiting.iter().find(at_gate)
    }

    /// What it waits for, for a person: `a person at manager, or 2026-…`.
    pub(crate) fn waits_for(&self) -> String {
        let named = self.waiting.iter().map(|waiting| match &waiting.on {
            WaitsFor::Person(_) if waiting.tool.is_some() => waiting.what().to_string(),
            on @ WaitsFor::Person(gate) => format!("{on} at {gate}"),
            on => on.to_string(),
        });
        named.collect::<Vec<_>>().join(", and for ")
    }
}

fn ms(at: &IsoTime) -> i64 {
    instant_ms(at).unwrap_or_default()
}

fn waiting(state: &RunState, log: &[Event], last: &Event) -> Vec<Waiting> {
    if state.is_terminal() {
        return Vec::new();
    }
    let mut begun: HashMap<&str, &IsoTime> = HashMap::new();
    for event in log {
        let id = match &event.payload {
            Payload::Decision(Decision::StepStarted(step)) => &step.step_id,
            Payload::Decision(Decision::ChildSpawned(child)) => &child.child_run_id,
            _ => continue,
        };
        begun.entry(id).or_insert(&event.at);
    }
    let since = |id: &str| *begun.get(id).unwrap_or(&&last.at);
    let open = state.steps.values().filter(|step| !step.phase.is_settled());
    let mut waiting: Vec<Waiting> = open
        .map(|step| Waiting {
            attempt: step.attempt,
            last_error: step.error.clone(),
            tool: asked_about(state, Some(&step.step_id)),
            ..Waiting::new(&step.step_id, waits_for(state, step), since(&step.step_id))
        })
        .collect();
    // The rest is no step's: what an agent or a director of one's own asked
    // for, and the gate a run is parked at.
    let gates = state.gates.iter();
    for open in gates.filter(|open| open.gate.step_id.is_none()) {
        let gate = &open.gate.gate_id;
        let on = WaitsFor::Person(gate.clone());
        waiting.push(Waiting {
            tool: open.gate.call.as_ref().map(|call| call.name.clone()),
            ..Waiting::new(gate, on, &open.opened_at)
        });
    }
    if state.steps.is_empty() {
        for event in state.in_flight.iter() {
            let asked = event.intent();
            waiting.push(Waiting::new(
                &asked.intent_id,
                called(&asked.call),
                &event.at,
            ));
        }
        let children = state.children.values();
        for child in children.filter(|child| child.status.is_none()) {
            let run_id = &child.child_run_id;
            let on = WaitsFor::Child(run_id.clone());
            waiting.push(Waiting::new(run_id, on, since(run_id)));
        }
        for wait in &state.signals.awaited {
            waiting.push(Waiting::new("", signalled(&wait.signal_name), &last.at));
        }
        for timer in state.timers.iter().filter(|timer| !timer.fired) {
            let id = &timer.timer_id;
            waiting.push(Waiting::new(
                id,
                WaitsFor::Until(timer.at.clone()),
                &last.at,
            ));
        }
    }
    let waits_on = run_report(state, &[state], false).waiting_on;
    if waiting.is_empty() && waits_on == Some(WaitingOn::Message) {
        waiting.push(Waiting::new("", WaitsFor::Message, &last.at));
    }
    waiting.sort_by_key(|waiting| ms(&waiting.since));
    waiting
}

/// What the kernel's own views say of what a step waits for: it needs no
/// record of an SDK's.
fn waits_for(state: &RunState, step: &StepView) -> WaitsFor {
    let id = &step.step_id;
    let mut timers = state.timers.iter().filter(|timer| !timer.fired);
    let until = |at: &IsoTime| WaitsFor::Until(at.clone());
    if step.phase == StepPhase::Scheduled || step.phase == StepPhase::Pending {
        let timer = timers.find(|timer| Some(&timer.timer_id) == step.timer_id.as_ref());
        return timer.map_or(WaitsFor::Other, |timer| until(&timer.at));
    }
    let mut gates = state.gates.iter();
    if let Some(open) = gates.find(|open| open.gate.step_id.as_ref() == Some(id)) {
        return WaitsFor::Person(open.gate.gate_id.clone());
    }
    let mut children = state.children.values();
    let child = children.find(|child| child.step_id.as_ref() == Some(id) && child.status.is_none());
    if let Some(child) = child {
        return WaitsFor::Child(child.child_run_id.clone());
    }
    let mut awaited = state.signals.awaited.iter();
    if let Some(wait) = awaited.find(|wait| wait.step_id.as_ref() == Some(id)) {
        return signalled(&wait.signal_name);
    }
    let call = format!("{id}-{}", step.attempt);
    let mut asked = state.in_flight.iter().map(|event| event.intent());
    let is_its = |asked: &str| asked == call || asked.ends_with(&format!("-{call}"));
    if let Some(asked) = asked.find(|asked| is_its(&asked.intent_id)) {
        return called(&asked.call);
    }
    let sleeps = [format!("sleep-{id}"), format!("wait-{id}")];
    let timer = timers.find(|timer| sleeps.iter().any(|sleep| *sleep == *timer.timer_id));
    timer.map_or(WaitsFor::Other, |timer| until(&timer.at))
}

/// The tool of the call that a gate of this step holds back.
fn asked_about(state: &RunState, step: Option<&Id>) -> Option<String> {
    let mut gates = state.gates.iter();
    let open = gates.find(|open| open.gate.step_id.as_ref() == step)?;
    Some(open.gate.call.as_ref()?.name.clone())
}

impl Waiting {
    fn new(step: &str, on: WaitsFor, since: &IsoTime) -> Self {
        Self {
            step: step.into(),
            on,
            since: since.clone(),
            attempt: 1,
            last_error: None,
            tool: None,
        }
    }

    /// What it waits for, for a person: `a person to approve refund`.
    fn what(&self) -> impl fmt::Display + '_ {
        struct What<'a>(&'a Waiting);
        impl fmt::Display for What<'_> {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.on.fmt(f)?;
                match &self.0.tool {
                    Some(tool) => write!(f, " to approve {tool}"),
                    None => Ok(()),
                }
            }
        }
        What(self)
    }

    /// Where it waits, for a person. A gate that holds back an agent's call
    /// has an id made of the call's, which says nothing the tool does not.
    fn place(&self) -> &str {
        match &self.on {
            WaitsFor::Person(gate) if self.tool.is_some() && **gate == *self.step => "",
            _ => &self.step,
        }
    }
}

/// The steps whose undo is still owed once the run ended, and why each undo
/// that was tried was not made.
fn not_undone(state: &RunState, owed: &[String]) -> Vec<NotUndone> {
    let undo = |step: &String| NotUndone {
        step: step.clone(),
        why: state
            .steps
            .get(&undo_id(step))
            .and_then(|undo| undo.error.clone()),
    };
    owed.iter().map(undo).collect()
}

fn signalled(name: &str) -> WaitsFor {
    match name {
        crate::event::kind::MESSAGE_AWAITED => WaitsFor::Message,
        name => WaitsFor::Signal(name.into()),
    }
}

fn called(call: &Call) -> WaitsFor {
    match call {
        Call::Kernel(Issued::ToolsRun(asked)) => WaitsFor::Tool(asked.call.name.clone()),
        Call::Kernel(Issued::InferenceComplete(_)) => WaitsFor::Model,
        call => WaitsFor::Op(call.name().into_owned()),
    }
}

/// The last step that failed with this very error, which the function then
/// ended with.
fn failed_step(state: &RunState, error: &Failure) -> Option<String> {
    let is_its = |step: &&StepView| {
        let is_own = step.step_id.starts_with("undo-") || &*step.step_id == "durable-stop";
        let why = step.error.as_ref();
        step.phase == StepPhase::Failed
            && !is_own
            && why.is_some_and(|why| why.code() == error.code() && why.message == error.message)
    };
    let failed = state.steps.values().filter(is_its);
    let last = failed.max_by_key(|step| step.settled_seq)?;
    Some(last.step_id.to_string())
}

/// `3 d 4 h`, `4 h 5 min`, `12 s`.
struct Lasted(Duration);

impl fmt::Display for Lasted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = self.0.as_secs();
        let (more, less) = match s {
            0..60 => return write!(f, "{s} s"),
            60..3_600 => ((s / 60, "min"), (s % 60, "s")),
            3_600..86_400 => ((s / 3_600, "h"), (s % 3_600 / 60, "min")),
            _ => ((s / 86_400, "d"), (s % 86_400 / 3_600, "h")),
        };
        write!(f, "{} {}", more.0, more.1)?;
        match less {
            (0, _) => Ok(()),
            (less, unit) => write!(f, " {less} {unit}"),
        }
    }
}

fn between(from: &IsoTime, to: &IsoTime) -> Lasted {
    let lasted = u64::try_from(ms(to).saturating_sub(ms(from))).unwrap_or(0);
    Lasted(Duration::from_millis(lasted))
}

impl Standing {
    /// How the run stands, and since when.
    fn write_phase(&self, f: &mut fmt::Formatter<'_>, parked_at: Option<&Waiting>) -> fmt::Result {
        let since_start = between(&self.started, &self.read_at);
        match self.phase {
            None => {
                let waited = self.unheld_for.map_or(since_start, Lasted);
                write!(f, "not taken: no worker has had it for {waited}")
            }
            Some(Phase::Ended) => {
                let lasted = between(&self.started, &self.last_event);
                write!(f, "{} after {lasted}", self.status.as_str())
            }
            Some(Phase::Parked) => {
                let since = parked_at.map_or(&self.last_event, |at| &at.since);
                write!(f, "parked for {}", between(since, &self.read_at))
            }
            Some(Phase::Undoing) => write!(f, "undoing, begun {since_start} ago"),
            Some(Phase::Running) => write!(f, "running for {since_start}"),
        }
    }

    /// Who has the run, or what waits for someone to.
    fn write_holder(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if !self.unheard.is_empty() {
            let (what, wait) = (unheard(&self.unheard), self.unheld_for);
            write!(f, "\n  {what} for a worker")?;
            // Of one never taken, the first line says since when.
            return match wait.filter(|_| self.phase.is_some()) {
                Some(waited) => write!(f, ", {}", Lasted(waited)),
                None => Ok(()),
            };
        }
        match (&self.holder, self.unheld_for) {
            (Some(holder), _) => write!(f, "\n  held by {}", holder.executor_id),
            (None, Some(waited)) if self.phase.is_some() => {
                write!(f, "\n  held by nobody, with work for {}", Lasted(waited))
            }
            _ => Ok(()),
        }
    }
}

impl Waiting {
    /// One wait, as a line under its run.
    fn write_line(&self, f: &mut fmt::Formatter<'_>, read_at: &IsoTime) -> fmt::Result {
        f.write_str("\n  waits")?;
        let place = self.place();
        if !place.is_empty() {
            write!(f, " at {place}")?;
        }
        if self.attempt > 1 {
            write!(f, ", attempt {},", self.attempt)?;
        } else if !place.is_empty() {
            f.write_str(",")?;
        }
        let lasted = between(&self.since, read_at);
        write!(f, " for {}, {lasted}", self.what())?;
        match &self.last_error {
            Some(why) => write!(f, "; before: {why}"),
            None => Ok(()),
        }
    }
}

impl fmt::Display for Standing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}  {}  ", self.run_id, self.director)?;
        let parked_at = self.parked_at();
        self.write_phase(f, parked_at)?;
        if let Some(misfit) = &self.parked {
            let at = parked_at.map_or("a gate", |at| &at.step);
            write!(f, "\n  parked at {at}: {misfit}")?;
        }
        if let Some(failed) = &self.failed_at {
            f.write_str("\n  ")?;
            failed.alone(f)?;
        }
        for waiting in &self.waiting {
            if parked_at == Some(waiting) {
                continue;
            }
            waiting.write_line(f, &self.read_at)?;
        }
        if self.phase == Some(Phase::Ended) && !self.owed.is_empty() {
            let failed = self.failed_at.as_ref();
            let left = failed.map(|failed| listed(&failed.not_undone));
            let left = left.unwrap_or_else(|| self.owed.join(", "));
            write!(f, "\n  not undone: {left}")?;
        }
        self.write_holder(f)
    }
}

/// `a message and an answer wait`, each kind once.
fn unheard(kinds: &[String]) -> String {
    let mut said: Vec<&str> = Vec::new();
    for kind in kinds {
        let word = match &**kind {
            "input.message" => "a message",
            "input.answer" => "an answer",
            "input.signal" => "a signal",
            "input.cancel" => "a cancel",
            "input.childEnded" => "the end of a run it started",
            "input.durable:stop" => "a stop",
            other => other,
        };
        if !said.contains(&word) {
            said.push(word);
        }
    }
    let waits = if said.len() == 1 { "waits" } else { "wait" };
    match said.pop() {
        Some(last) if said.is_empty() => format!("{last} {waits}"),
        Some(last) => format!("{} and {last} {waits}", said.join(", ")),
        None => String::new(),
    }
}

/// `, attempt 2`, or nothing for the first.
fn nth(attempt: u64) -> String {
    match attempt {
        1 => String::new(),
        nth => format!(", attempt {nth}"),
    }
}

/// One line for a person: `14 step.failed charge, attempt 2: card declined`.
/// What it says of a kind may grow; read [`payload`](crate::event::NewEvent)
/// for what a program needs.
impl fmt::Display for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.seq, self.payload.kind())?;
        match &self.payload {
            Payload::Decision(decision) => decided(decision, f),
            Payload::Intent(intent) => {
                write!(f, " {}", intent.intent_id)?;
                match called(&intent.call) {
                    // The kind names it already.
                    WaitsFor::Op(_) => Ok(()),
                    called => write!(f, ", {called}"),
                }
            }
            Payload::Outcome(Outcome { intent_id, answer }) => {
                write!(f, " {intent_id}")?;
                let failure = match answer {
                    Answer::Kernel(answer) => answer.result().failure(),
                    Answer::Module { result, .. } => result.failure(),
                };
                failure.map_or(Ok(()), |why| write!(f, ": {why}"))
            }
            Payload::Input(input) => taken(input, f),
            Payload::ModuleDecision(_) | Payload::ModuleInput(_) => Ok(()),
        }
    }
}

fn decided(decision: &Decision, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match decision {
        Decision::RunStarted(run) => write!(f, " {}", run.director_ref),
        Decision::DirectorResolved(to) => write!(f, " {}", to.director_ref),
        Decision::RunFailed(run) => write!(f, ": {}", run.error),
        Decision::StepStarted(step) => write!(f, " {}{}", step.step_id, nth(step.attempt.get())),
        Decision::StepCompleted(step) => write!(f, " {}{}", step.step_id, nth(step.attempt.get())),
        Decision::StepFailed(step) => {
            let attempt = nth(step.attempt.get());
            write!(f, " {}{attempt}: {}", step.step_id, step.error)
        }
        Decision::StepAttemptScheduled(step) => {
            let attempt = nth(step.next_attempt.get());
            write!(
                f,
                " {}{attempt}: at {}",
                step.step_id,
                step.fire_at.as_str()
            )
        }
        Decision::StepSkipped(step) | Decision::CancelPropagated(step) => {
            write!(f, " {}", step.step_id)
        }
        Decision::TimerSet(timer) => write!(f, " {}: at {}", timer.timer_id, timer.at.as_str()),
        Decision::TimerCleared(timer) => write!(f, " {}", timer.timer_id),
        Decision::SignalAwaited(wait) | Decision::SignalAbandoned(wait) => {
            write!(f, " {}", wait.signal_name)
        }
        Decision::GateOpened(gate) => match (misfit_at(gate), &gate.reason) {
            (Some(misfit), _) => write!(f, " {}: {misfit}", gate.gate_id),
            (None, Some(reason)) => write!(f, " {}: {reason}", gate.gate_id),
            (None, None) => write!(f, " {}", gate.gate_id),
        },
        Decision::GateCleared(gate) => write!(f, " {}", gate.gate_id),
        Decision::ChildSpawned(child) => {
            write!(f, " {}, {}", child.child_run_id, child.director_ref)
        }
        Decision::ChildCancelRequested(child) => write!(f, " {}", child.child_run_id),
        _ => Ok(()),
    }
}

fn taken(input: &Input, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match input {
        Input::Signal(signal) => write!(f, " {}", signal.signal_name),
        Input::Cancel(cancel) => write!(f, ": {}", cancel.reason),
        Input::Timer(timer) => write!(f, " {}", timer.timer_id),
        Input::Answer(answer) => write!(f, " {}", answer.gate_id),
        Input::ChildEnded(child) => {
            write!(f, " {}", child.child_run_id)?;
            let why = child.end.error.as_ref();
            why.map_or(Ok(()), |why| write!(f, ": {why}"))
        }
        Input::Refused(why) => write!(f, " {}: {}: {}", why.kind, why.code, why.message),
        Input::Message(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn how_long_it_lasted_is_said_in_two_units_at_most() {
        let said = |s| Lasted(Duration::from_secs(s)).to_string();
        let lasted = [0, 59, 60, 61, 14_700, 7_200, 86_400, 273_600].map(said);
        let is = [
            "0 s",
            "59 s",
            "1 min",
            "1 min 1 s",
            "4 h 5 min",
            "2 h",
            "1 d",
            "3 d 4 h",
        ];
        assert_eq!(lasted, is);
    }

    #[test]
    fn a_standing_is_a_page_for_a_person() {
        let at = |time: &str| IsoTime::new(format!("2026-03-02T{time}Z")).unwrap();
        let mut standing = Standing {
            run_id: Id::new("b-1").unwrap(),
            director: "travel/trip".into(),
            hash: Some("1".into()),
            status: RunStatus::Running,
            phase: Some(Phase::Running),
            waiting: vec![Waiting {
                step: "charge".into(),
                on: WaitsFor::Tool("charge".into()),
                since: at("13:04:48"),
                attempt: 2,
                last_error: Some(Failure::new("card-busy", "try later")),
                tool: None,
            }],
            failed_at: None,
            parked: None,
            owed: vec!["book".into()],
            started: at("09:00:00"),
            last_event: at("13:04:59"),
            read_at: at("13:05:00"),
            holder: Some(Holder {
                executor_id: crate::Name::new("worker-7").unwrap(),
                lease: 1,
                expires_at: at("13:05:30"),
            }),
            unheld_for: None,
            unheard: Vec::new(),
        };
        let said = "b-1  travel/trip  running for 4 h 5 min\n  \
             waits at charge, attempt 2, for tool charge, 12 s; before: card-busy: try later\n  \
             held by worker-7";
        assert_eq!(standing.to_string(), said);

        // Its worker is gone, and it is undoing.
        standing.phase = Some(Phase::Undoing);
        (standing.holder, standing.unheld_for) = (None, Some(Duration::from_secs(61)));
        standing.waiting.clear();
        standing.failed_at = Some(FailedAt {
            step: Some("charge".into()),
            error: Failure::new("card-declined", "no"),
            not_undone: Vec::new(),
        });
        let said = "b-1  travel/trip  undoing, begun 4 h 5 min ago\n  \
             failed at step charge: card-declined: no\n  \
             held by nobody, with work for 1 min 1 s";
        assert_eq!(standing.to_string(), said);

        standing.phase = Some(Phase::Ended);
        standing.status = RunStatus::Cancelled;
        (standing.failed_at, standing.unheld_for) = (None, None);
        let said = "b-1  travel/trip  cancelled after 4 h 4 min\n  not undone: book";
        assert_eq!(standing.to_string(), said);
    }
}
