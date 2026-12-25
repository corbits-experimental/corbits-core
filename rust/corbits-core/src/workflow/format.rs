//! The format of durable functions, as a run's log holds it: the module
//! `durable` and the ids made of a step, beside the [record](super::record)
//! each step has. Every engine of any language writes the same (`sdk/durable`
//! of the conformance rules).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::sync::{Arc, LazyLock};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::event::shapes::present;
use crate::event::{Failure, Id};
use crate::fnv::fnv1a64;
use crate::ids::{child_run_id, safe_id};
use crate::modules::{InputName, Module, ModuleError, ModuleEvent, ModuleSpec, Shape};
use crate::shaped::Shaped;
use crate::state::RunState;

/// The module's name, by which alone a run is known for a durable function's.
pub(super) const NAME: &str = "durable";

/// The version of the whole format: of the records, the ids and the order of
/// what a decision writes too.
const VERSION: u64 = 1;

/// The code a run fails with that was denied at a gate it was
/// [parked at](is_parked_at): what it did is then undone. Approved, its
/// function is tried again.
pub const CHANGED: &str = "durable-changed";

/// The gate a run is parked at, the `park`th time it is: each has its own, so
/// an answer says which problem it is about.
pub(super) fn changed_gate(park: usize) -> String {
    format!("{CHANGED}-{park}")
}

/// Whether the gate is one a run is parked at, when its function no longer
/// does what the run's log says it did: `durable-changed-1`, and `-2` when it
/// is parked again. No step of a workflow has such an id.
pub fn is_parked_at(gate_id: &str) -> bool {
    let park = gate_id.strip_prefix(CHANGED);
    park.is_some_and(|park| park.starts_with('-'))
}

/// The step a stop is taken as.
pub(super) const STOP_STEP: &str = "durable-stop";

/// Ends a workflow in good order: what the function waits for is let go,
/// what it did is undone, and the run fails as `stopped`.
/// [`Run::stop`](crate::Run::stop) sends it. A cancel ends a run at once and
/// undoes nothing: [`Reading::owed`](super::Reading::owed) says what it left.
pub const STOP: InputName<Stop> = InputName::new(NAME, "stop");

/// Why a run is to stop.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, crate::Shaped)]
#[non_exhaustive]
pub struct Stop {
    /// In words, which the run fails with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Stop {
    /// For this reason.
    pub fn because(reason: impl Into<String>) -> Self {
        Self {
            reason: Some(reason.into()),
        }
    }
}

/// Why a parked run's function does not fit its log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum Why {
    /// The log's record of the step cannot be read, or what it gave was
    /// erased, so the function cannot be run on past it.
    Unread,
    /// It asks for something else at the step than the log's.
    Asks,
    /// It begins the step, which the log does not hold.
    Begins,
    /// It lets go of the step, which the log still waits for.
    LetsGo,
    /// It waits for the step, which the log let go.
    Waits,
    /// It does not come to the step, which the log holds.
    Gone,
    /// It ends where the log goes on.
    Ends,
    /// Something this release has no word for, in the word of the SDK that
    /// parked the run.
    #[serde(untagged)]
    Other(String),
}

/// What does not fit between a function and a run's log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct Problem {
    /// What the function does otherwise.
    pub why: Why,
    /// At which step, unless it ended.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub step: Option<String>,
}

impl Problem {
    pub(super) fn new(why: Why, step: &str) -> Self {
        let step = Some(step.into());
        Self { why, step }
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let step = self.step.as_deref().unwrap_or("?");
        match &self.why {
            Why::Unread => write!(
                f,
                "this release cannot read what the log says step {step} asked for, or what it gave was erased"
            ),
            Why::Asks => write!(f, "the workflow now asks for something else at step {step}"),
            Why::Begins => write!(
                f,
                "the workflow now begins step {step}, which the log does not have there"
            ),
            Why::LetsGo => write!(
                f,
                "the workflow now lets go of step {step}, which the log still waits for"
            ),
            Why::Waits => write!(
                f,
                "the workflow now waits for step {step}, which the log let go"
            ),
            Why::Gone => write!(
                f,
                "the workflow no longer comes to step {step}, which the log holds"
            ),
            Why::Ends => f.write_str("the workflow now ends where the log goes on"),
            Why::Other(why) => write!(f, "the workflow does not fit the log at step {step}: {why}"),
        }
    }
}

struct Durable(ModuleSpec);

static DURABLE: LazyLock<Arc<Durable>> = LazyLock::new(|| {
    let step = || Shape::object().required("step", Shape::string());
    let whys = [
        "unread", "asks", "begins", "lets-go", "waits", "gone", "ends",
    ];
    let problem = Shape::object()
        .required("why", Shape::one_of(whys))
        .optional("step", Shape::string());
    let kept = Shape::object()
        .required("inputId", Shape::string())
        .required("kind", Shape::string())
        .optional("data", Shape::any());
    let parked = Shape::object()
        .required("problem", problem)
        .required("seen", u64::shape())
        .required("directorHash", Shape::string())
        .optional("was", Shape::string());
    let spec = ModuleSpec::builder(NAME)
        .version(VERSION)
        .event("kept", kept)
        .event("doubted", step())
        .event("late", step().optional("output", Shape::any()))
        .event("parked", parked)
        .event("ended", Shape::object().required("error", Shape::object()))
        .input("stop", Shape::object().optional("reason", Shape::string()))
        .build();
    Arc::new(Durable(spec.expect("its names and shapes are right")))
});

/// The module a workflow records in its run's log beside the protocol's own
/// events. A reader that has not the workflow holds this to
/// [read](super::Reading::of) where a run stands.
pub fn module() -> Arc<dyn Module> {
    DURABLE.clone()
}

impl Module for Durable {
    fn spec(&self) -> &ModuleSpec {
        &self.0
    }

    fn init(&self) -> Result<Value, ModuleError> {
        Ok(json!({ "kept": [], "doubted": [], "late": [], "parked": [], "ended": [] }))
    }

    /// The state is a list of what each event says.
    fn reduce(
        &self,
        mut state: Value,
        event: ModuleEvent<'_>,
        _: &RunState,
    ) -> Result<Value, ModuleError> {
        if let ModuleEvent::Decision { name, data, .. } = event {
            let list = state.get_mut(name).and_then(Value::as_array_mut);
            let list = list.ok_or_else(|| format!("{NAME} has no event {name}"))?;
            list.push(data.clone());
        }
        Ok(state)
    }
}

/// An input that came when no step waited for its kind.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Kept {
    pub input_id: String,
    pub kind: String,
    /// None where no event could hold it: the step that takes it gives null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub data: Option<Value>,
}

/// How a run was parked last.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Parked {
    pub problem: Problem,
    /// The `settledSeq` of the last step the function had been handed.
    #[serde(deserialize_with = "seq")]
    pub seen: u64,
    pub director_hash: String,
    /// The hash of the code the run last went on under, where that was
    /// another.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub was: Option<String>,
}

/// A whole number, of which the longest there is stands for any longer.
fn seq<'de, D: Deserializer<'de>>(held: D) -> Result<u64, D::Error> {
    let number = Value::deserialize(held)?;
    let long = || number.as_f64().filter(|n| n.fract() == 0.0 && *n >= 0.0);
    let seq = number.as_u64().or_else(|| long().map(|_| u64::MAX));
    seq.ok_or_else(|| serde::de::Error::custom("it is no whole number"))
}

/// The module's state, read once and then kept up to date.
#[derive(Clone, Debug, Default)]
pub(super) struct Held {
    /// What came when no step waited for its kind, and none has taken since.
    pub kept: VecDeque<Kept>,
    pub doubted: HashSet<String>,
    /// What a step gave once it was no longer waited for, `None` of what no
    /// event could hold.
    pub late: HashMap<String, Vec<Option<Value>>>,
    /// How often the run was parked.
    pub parks: usize,
    /// How it was last. None too where that cannot be read: its function is
    /// then tried again at once, and held against all of its log.
    pub parked: Option<Parked>,
    /// Why it was, which alone a reader is told.
    pub problem: Option<Problem>,
    /// Why the function is over.
    pub ended: Option<Failure>,
    /// What an event lacks that a reader needs of it. A decision takes that
    /// for one of its kind that says no more, and goes on: a run that failed
    /// for it would leave what it did, and nobody could stop or cancel it.
    pub unread: Option<Failure>,
}

impl Held {
    /// What `state` holds of the module for one who reads where the run
    /// stands, which it is refused without.
    ///
    /// # Errors
    ///
    /// As [`of`](Self::of), and when an event lacks what is read from it.
    pub fn of_a_workflow(state: &RunState) -> Result<Self, Failure> {
        if !state.declares(NAME) {
            let why = "no workflow decides this run";
            return Err(Failure::new("no-durable-module", why));
        }
        let held = Self::of(state)?;
        held.unread.clone().map_or(Ok(held), Err)
    }

    /// What `state` holds of the module: nothing in a run that a workflow
    /// takes over from another director.
    ///
    /// # Errors
    ///
    /// When it is of another version, or its values were erased.
    pub fn of(state: &RunState) -> Result<Self, Failure> {
        let Some(module) = state.modules.get(NAME) else {
            if state.declares(NAME) {
                let why = "the run was read without the module `durable`: hold workflow::module()";
                return Err(Failure::new("module-absent", why));
            }
            return Ok(Self::default());
        };
        if module.unread.is_some() {
            let why = format!(
                "the run declared a version of {NAME} that is not {VERSION}, the one read here: \
                 use a release of this crate that reads it"
            );
            return Err(Failure::new("module-version", why));
        }
        if module.absent {
            let why = "what the workflow kept in the log was erased, so nothing can tell";
            return Err(Failure::new("blobs-absent", why));
        }
        let mut held = Self::read(&module.state);
        if !held.kept.is_empty() {
            let steps = state.steps.values();
            let taken = steps.filter_map(|step| step.input_id.as_deref());
            let taken: HashSet<&str> = taken.collect();
            (held.kept).retain(|kept| !taken.contains(kept.input_id.as_str()));
        }
        Ok(held)
    }

    fn read(state: &Value) -> Self {
        #[cfg(test)]
        tests::READS.set(tests::READS.get() + 1);
        let list = |name: &str| state[name].as_array().into_iter().flatten();
        let mut late: HashMap<String, Vec<Option<Value>>> = HashMap::new();
        for gave in list("late") {
            if let Some(step) = gave["step"].as_str() {
                let outputs = late.entry(step.into()).or_default();
                outputs.push(gave.get("output").cloned());
            }
        }
        let mut unread = None;
        let doubted = list("doubted").filter_map(|doubt| {
            let step = doubt["step"].as_str();
            if step.is_none() {
                unread = Some(lacks("doubted", "it names no step"));
            }
            step.map(Into::into)
        });
        let doubted = doubted.collect();
        let mut problem = None;
        for held in list("parked") {
            problem = Problem::deserialize(&held["problem"])
                .map_err(|why| unread = Some(lacks("parked", &why.to_string())))
                .ok();
        }
        let parked = list("parked").next_back();
        let parked = parked.and_then(|park| Parked::deserialize(park).ok());
        let mut ended = None;
        for held in list("ended") {
            let error = error_of(&held["error"]).unwrap_or_else(|why| {
                let why = lacks("ended", &why.to_string());
                unread = Some(why.clone());
                why
            });
            ended.get_or_insert(error);
        }
        Self {
            kept: (list("kept").map(Kept::deserialize))
                .filter_map(Result::ok)
                .collect(),
            doubted,
            late,
            parks: list("parked").count(),
            parked,
            problem,
            ended,
            unread,
        }
    }

    /// The gate a parked run waits at: that of its last park, while it is
    /// open.
    pub fn parked_at(&self, state: &RunState) -> Option<Id> {
        let gate = changed_gate(self.parks);
        let mut gates = state.gates.iter().map(|open| &open.gate.gate_id);
        gates.find(|open| ***open == *gate).cloned()
    }
}

/// An error as an event of the module holds it, a key it does not know let
/// be.
fn error_of(held: &Value) -> Result<Failure, serde_json::Error> {
    let known = ["message", "code", "rule", "retryable", "retryAfterMs"];
    let fields = held.as_object().into_iter().flatten();
    let fields = fields.filter(|(key, _)| known.contains(&key.as_str()));
    let fields = fields.map(|(key, value)| (key.clone(), value.clone()));
    Failure::deserialize(Value::Object(fields.collect()))
}

/// The failure of a reader that finds an event of the module without what it
/// reads from it, for it can tell no part of what is recorded there from the
/// rest. It is that of a run too whose function ended so.
fn lacks(event: &str, why: &str) -> Failure {
    let why = format!(
        "the event {NAME}:{event} in the run's log cannot be read ({why}): look at the events \
         around it for what became of the run"
    );
    Failure::new("unread", why)
}

/// The steps ever in doubt, in the order they were, as the module's state
/// holds them.
pub(super) fn doubted(state: &Value) -> Vec<String> {
    let doubted = state["doubted"].as_array().into_iter().flatten();
    let steps = doubted.filter_map(|doubt| doubt["step"].as_str());
    steps.map(Into::into).collect()
}

/// Whether an attempt that failed so may have had its effect all the same,
/// where it has one.
pub(super) fn is_doubtful(why: &Failure) -> bool {
    matches!(
        why.code(),
        Some("timeout" | "interrupted" | "aborted" | "port-error")
    )
}

/// The longest a name may be that is a step's id as it is, which leaves room
/// for the ids made of it.
const LONGEST: usize = 80;

/// A step's id made of the name an author gave: the name where it can be
/// one, else a readable start of it and its hash.
pub(crate) fn step_name(name: &str) -> String {
    let fits = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let is_own = name.starts_with("undo-") || name.starts_with("durable-");
    let is_plain = name.len() <= LONGEST
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(fits);
    if is_plain && !is_own {
        return name.into();
    }
    let readable = name.chars().map(|c| if fits(c) { c } else { '_' });
    let readable: String = readable.take(61).collect();
    format!("x-{readable}_{}", fnv1a64(name))
}

/// The call of attempt `attempt` of a step.
pub(super) fn call_id(step: &str, attempt: u64) -> Id {
    id(&format!("{step}-{attempt}"))
}

/// The step and the attempt an id is made of, which ends with them: that of a
/// call, or of a timer without its first word.
pub(super) fn attempt_of(made: &str) -> Option<(&str, u64)> {
    let (step, nth) = made.rsplit_once('-')?;
    let attempt: u64 = nth.parse().ok()?;
    // `01` and `+1` read as one too.
    (attempt.to_string() == nth).then_some((step, attempt))
}

/// An id made of a step's. A step of an engine's is short enough for each of
/// them; a log may hold a longer one, whose ids are cut and hashed.
pub(super) fn id(made: &str) -> Id {
    safe_id(made)
}

/// The step that takes back the effect of `step`.
pub(crate) fn undo_id(step: &str) -> Id {
    id(&format!("undo-{step}"))
}

/// The step an undo is of, by its id.
pub(super) fn undone_by(undo: &str) -> Option<&str> {
    undo.strip_prefix("undo-")
}

pub(super) fn child_id(state: &RunState, step: &str, attempt: u64) -> Id {
    let run = state.status.run_id.as_deref().unwrap_or_default();
    child_run_id(run, step, attempt)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::time::Duration;

    use super::*;
    use crate::director::{Cause, Director};
    use crate::testing::TestRun;
    use crate::{Flow, ToolName, Workflow};

    thread_local! {
        /// How often the module's state was read.
        pub static READS: Cell<usize> = const { Cell::new(0) };
    }

    #[test]
    fn what_is_in_doubt_is_read_once_a_decision_however_many_steps_failed() {
        const SEND: ToolName<Value, ()> = ToolName::new("send");
        async fn sends(flow: Flow, (): ()) -> Result<(), Failure> {
            let send = |n: u32| {
                let send = flow.call_tool(SEND, &json!({ "n": n }));
                send.timeout(Duration::from_secs(1)).idempotent()
            };
            let gave = futures_util::future::join_all((0..50).map(send)).await;
            gave.into_iter().collect()
        }
        let sends = Workflow::new("t", "1", sends);
        let mut run = TestRun::start_beside(["send"], sends.clone(), ());
        for _ in 0..50 {
            run.tool_fails(SEND, Failure::new("interrupted", "it died"));
        }
        run.pass(Duration::from_secs(9));
        let doubted = Held::of(run.state()).unwrap().doubted;
        assert_eq!(doubted.len(), 50);
        let at = run.state().status.started_at.clone().unwrap();
        READS.set(0);
        sends.decide(run.state(), &Cause::Started { at }).unwrap();
        assert_eq!(READS.get(), 1);
    }
}
