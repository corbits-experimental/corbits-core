//! The director (§5): the pure decision function a run executes.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::error::Error;
use std::fmt;
use std::num::NonZeroU64;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};

pub use crate::commands::{check_commands, InvalidCommands};
pub use crate::draft::{Draft, Gate, On};

use crate::event::classed::{InputEvent, IntentEvent, OutcomeEvent, Received};
use crate::event::kind::{classify, Class, KindOf};
use crate::event::shapes::Ref;
use crate::event::{
    Actor, Decision, Event, Failure, Id, Intent, IsoTime, Issued, Name, NewEvent, Outcome, Payload,
};
use crate::in_words::debug_in_words;
use crate::json::{object, to_json};
use crate::modules::Module;
use crate::state::{reduce, RunState};
use crate::tool::Tool;
use crate::transition::UNSERVED_CODES;
use crate::workflow::Misfit;

/// Why `decide` is called, written as §5's `Cause`. The protocol fixes the
/// set, so a `match` that names all three covers every cause.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Cause {
    /// The run's first decision; `at` is the `run.started` event's.
    Started {
        /// The "now" of the decision.
        at: IsoTime,
    },
    /// An input, as the log records it but without its `sigs`.
    Input {
        /// Its [`input`](InputEvent::input) is the kernel's or a module's.
        event: Box<InputEvent>,
    },
    /// A port's answer, with the intent it answers.
    Outcome {
        /// What the port answered, a failure of its own among it.
        event: Box<OutcomeEvent>,
        /// What it was asked, so a director need not remember it.
        intent: Box<IntentEvent>,
    },
}

impl Cause {
    /// The kind of the event decided on, or `started`.
    pub fn kind(&self) -> Cow<'static, str> {
        match self {
            Cause::Started { .. } => "started".into(),
            Cause::Input { event } => event.payload.kind(),
            Cause::Outcome { event, .. } => event.payload.kind(),
        }
    }

    /// When the event decided on was appended, the clock a pure `decide`
    /// reads.
    pub fn at(&self) -> &IsoTime {
        match self {
            Cause::Started { at } => at,
            Cause::Input { event } => &event.at,
            Cause::Outcome { event, .. } => &event.at,
        }
    }

    /// The input decided on, when one is.
    pub fn input(&self) -> Option<Received<'_>> {
        match self {
            Cause::Input { event } => Some(event.input()),
            _ => None,
        }
    }

    /// What a port was asked and what it answered, when that is decided on.
    pub fn outcome(&self) -> Option<(&Intent, &Outcome)> {
        match self {
            Cause::Outcome { event, intent } => Some((intent.intent(), event.outcome())),
            _ => None,
        }
    }
}

/// What a director asks of the executor (§5). It is judged as the JSON it
/// is on the wire, so one a Rust director builds and one read from another
/// language are refused alike.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Command {
    /// A decision; the executor fills the envelope.
    Append(Decision),
    /// A call of a driven port, under the intent id the director names or
    /// one the executor mints.
    Issue {
        /// What to ask, whose variant names the port and op.
        input: Issued,
        /// Unused so far in the run; the executor mints one when absent.
        intent_id: Option<Id>,
    },
    /// An event of a module the director carries.
    ModuleEvent {
        /// The module's name, which the director must carry.
        module: String,
        /// The event's name within the module, without the module's own.
        name: String,
        /// What the event says, checked against the shape its module
        /// declares.
        data: Value,
    },
    /// A call of an op of a module the director carries. `key` is the one
    /// its adapter makes the effect once under, kept across retries; the
    /// run's id and the intent's stand in for one not given.
    ModuleCall {
        /// The module's name, which the director must carry.
        module: String,
        /// The op's name within the module.
        op: String,
        /// What the op is called with, checked against its input shape.
        input: Value,
        /// The idempotency key of the effect, not empty when given. Two runs
        /// whose directors give one key share the call.
        key: Option<String>,
        /// Unused so far in the run; the executor mints one when absent.
        intent_id: Option<Id>,
    },
    /// Ends the run `completed`.
    Complete {
        /// What the run was for, when it gives anything back.
        output: Option<Ref>,
    },
    /// Ends the run `failed`.
    Fail {
        /// Why. Its code is the director's own to choose, but for the two in
        /// [`UNSERVED_CODES`].
        error: Failure,
    },
    /// A command as a director in another language wrote it, whether or not
    /// it is one: a host of such directors passes it on to be judged with
    /// the rest.
    #[doc(hidden)]
    Wire(Value),
}

impl Command {
    /// Whether it only records a decision, which is all that is taken on a
    /// cancel.
    pub(crate) fn appends(&self) -> bool {
        match self {
            Command::Append(_) => true,
            Command::Wire(command) => command["type"] == "append",
            _ => false,
        }
    }

    /// The command as the wire spells it, which is what is judged.
    pub fn to_json(&self) -> Value {
        match self {
            Command::Append(decision) => {
                let event = json!({ "kind": decision.kind(), "data": decision.data() });
                json!({ "type": "append", "event": event })
            }
            Command::Issue { input, intent_id } => {
                let (port, op) = input.op().name().split_once('.').unwrap_or_default();
                object([
                    ("type", Some(json!("issue"))),
                    ("port", Some(json!(port))),
                    ("op", Some(json!(op))),
                    ("input", Some(input.to_json())),
                    ("intentId", intent_id.as_ref().map(to_json)),
                ])
            }
            Command::ModuleEvent { module, name, data } => {
                json!({ "type": "module", "kind": format!("{module}:{name}"), "data": data })
            }
            Command::ModuleCall {
                module,
                op,
                input,
                key,
                intent_id,
            } => object([
                ("type", Some(json!("module"))),
                ("kind", Some(json!(format!("intent.{module}:{op}")))),
                ("data", Some(input.clone())),
                ("key", key.as_ref().map(to_json)),
                ("intentId", intent_id.as_ref().map(to_json)),
            ]),
            Command::Complete { output } => object([
                ("type", Some(json!("complete"))),
                ("output", output.as_ref().map(to_json)),
            ]),
            Command::Fail { error } => json!({ "type": "fail", "error": error }),
            Command::Wire(command) => command.clone(),
        }
    }
}

/// Folds a decision a director is about to append into `state`, for
/// [`Draft`], which decides further on it within the same `decide`. The
/// envelope is a stand-in made at `at`: the event the executor appends has an
/// id and a time of its own. Public for the conformance harness.
#[doc(hidden)]
pub fn apply_decision(state: &mut RunState, decision: Decision, at: &IsoTime) {
    let seq = state.head + 1;
    let id = |id: String| Id::new(id).unwrap_or_else(|_| unreachable!("letters, - and digits"));
    let run_id = state.status.run_id.clone();
    let event = NewEvent::new(
        run_id.unwrap_or_else(|| id("draft".into())),
        id(format!("draft-{seq}")),
        at.clone(),
        Actor {
            executor_id: Name::new("director").unwrap_or_else(|_| unreachable!("a name")),
            lease: NonZeroU64::MIN,
        },
        Payload::Decision(decision),
    );
    reduce(state, &Event { seq, event });
}

/// Why a director could not decide: the run fails `director-error` with its
/// message. `?` takes any error, and words `.into()` one.
pub type DirectorError = Box<dyn Error + Send + Sync>;

/// What a run does next: a pure function from its state, and why it is asked,
/// to commands.
///
/// ```
/// use corbits_core::director::{Cause, Command, Director, DirectorError, Directors};
/// use corbits_core::event::shapes::Ref;
/// use corbits_core::state::RunState;
///
/// /// Completes with what its trigger says.
/// struct Echo;
///
/// impl Director for Echo {
///     fn director_ref(&self) -> &str {
///         "demo/echo"
///     }
///
///     fn hash(&self) -> &str {
///         "echo-1"
///     }
///
///     fn decide(&self, state: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
///         let trigger = state.status.trigger.as_ref().ok_or("the run has no trigger")?;
///         let said = trigger.payload["text"].as_str().ok_or("the trigger has no text")?;
///         Ok(vec![Command::Complete { output: Some(Ref::text(said)) }])
///     }
/// }
///
/// let directors = Directors::new(vec![std::sync::Arc::new(Echo)])?;
/// assert_eq!(directors.current().count(), 1);
/// # Ok::<(), corbits_core::director::InvalidDirectors>(())
/// ```
pub trait Director: Send + Sync {
    /// The name runs ask for it by, `directorRef` on `run.started`: segments
    /// of lowercase letters, digits and `-` joined by `/`.
    fn director_ref(&self) -> &str;

    /// Its version. Change it whenever `decide` would answer some state
    /// otherwise than it did: a run is continued by the version its log
    /// names while an executor holds that one, see
    /// [`Directors::with_previous`].
    fn hash(&self) -> &str;

    /// The directors it may spawn, held with it.
    fn directors(&self) -> &[Arc<dyn Director>] {
        &[]
    }

    /// The tools it carries, each with what runs it. A
    /// [`LocalRuntime`](crate::LocalRuntime) serves them to this director's
    /// runs; an executor elsewhere serves its own under the same names.
    fn tools(&self) -> &[Tool] {
        &[]
    }

    /// The modules it declares on `director.resolved` and decides with.
    fn modules(&self) -> &[Arc<dyn Module>] {
        &[]
    }

    /// Whether its runs ask a model. What is given no model then says so as
    /// it is built or starts such a run, and not when the run first asks.
    fn asks_model(&self) -> bool {
        false
    }

    /// What to do about `cause`, which `state` already holds.
    ///
    /// The same state and cause must give the same commands, so read the
    /// time off the cause and mint no ids. No command at all waits for the
    /// next cause, and at most one may complete or fail the run. On an
    /// `input.cancel` the run is ended whatever is answered, and only what
    /// the commands append is kept. An error, or a panic unless the program
    /// aborts on one, ends the run for good as `director-error`.
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError>;

    /// Whether it could go on with this run: a workflow and a document can
    /// tell, and what cannot says yes. One that wraps another passes it on.
    ///
    /// # Errors
    ///
    /// What the run would be parked for.
    fn fits(&self, _state: &RunState) -> Result<(), Misfit> {
        Ok(())
    }

    /// Whoever had it decide is gone, so what it kept between decisions to
    /// save time is of no more use.
    #[doc(hidden)]
    fn forget_runs(&self) {}
}

impl<D: Director + ?Sized> Director for Arc<D> {
    fn director_ref(&self) -> &str {
        (**self).director_ref()
    }

    fn hash(&self) -> &str {
        (**self).hash()
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        (**self).directors()
    }

    fn tools(&self) -> &[Tool] {
        (**self).tools()
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        (**self).modules()
    }

    fn asks_model(&self) -> bool {
        (**self).asks_model()
    }

    fn fits(&self, state: &RunState) -> Result<(), Misfit> {
        (**self).fits(state)
    }

    fn forget_runs(&self) {
        (**self).forget_runs();
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        (**self).decide(state, cause)
    }
}

/// What `director` decided: its commands, or the failure its run ends with.
///
/// An `Err` that is a [`Failure`] is the decision to fail with it, as
/// [`Command::Fail`] is, so `?` on a tool's reply keeps the tool's code. Any
/// other is thrown: `director-error`.
///
/// A child its node gave up on ended with one of [`UNSERVED_CODES`], which
/// only a node may end a run with. So `?` on such a child's reply fails its
/// parent as `child-failed`, and not as `invalid-commands`, which would lose
/// what the child said.
pub(crate) fn decided(
    director: &dyn Director,
    cause: &Cause,
    answer: Result<Vec<Command>, DirectorError>,
) -> Result<Vec<Command>, Failure> {
    answer.or_else(|thrown| match thrown.downcast::<Failure>() {
        Ok(mut error) => {
            if error.code().is_some_and(|c| UNSERVED_CODES.contains(&c)) {
                error.code = Some("child-failed".into());
            }
            Ok(vec![Command::Fail { error: *error }])
        }
        Err(thrown) => {
            let (reference, kind) = (director.director_ref(), cause.kind());
            let message = format!("director {reference} threw deciding {kind}: {thrown}");
            Err(Failure::new("director-error", message))
        }
    })
}

/// What a run of `director` would wait for in vain after these commands: a
/// child nobody runs, or an input every executor refuses. The run would not
/// fail, only never go on.
pub(crate) fn in_vain(director: &dyn Director, commands: &[Command]) -> Option<String> {
    let reference = director.director_ref();
    commands.iter().find_map(|command| match command {
        Command::Append(Decision::ChildSpawned(child)) => {
            let of = &*child.director_ref;
            let mut held = director.directors().iter();
            (!held.any(|held| held.director_ref() == of)).then(|| {
                format!(
                    "{reference} starts a run of {of}, which it was not given: \
                     add .child(..), or list it in directors()"
                )
            })
        }
        Command::Append(Decision::SignalAwaited(wait)) => {
            let KindOf::Module {
                class: Class::Input,
                module,
                name,
            } = classify(&wait.signal_name)
            else {
                return None;
            };
            let taken = director.modules().iter().any(|held| {
                held.spec().name() == module && held.spec().inputs().contains_key(name)
            });
            (!taken).then(|| {
                format!(
                    "{reference} waits for the input {module}:{name}, which no module of it \
                     takes: add .module(..), or list it in modules()"
                )
            })
        }
        _ => None,
    })
}

/// How an executor finds the director of a run.
pub trait Resolver: Send + Sync {
    /// The director that decides a run of `reference` whose log names
    /// `hash`.
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>>;

    /// The director that decides this run, for a resolver that holds some of
    /// one run alone. It is [`resolve`](Self::resolve)'s otherwise.
    fn resolve_run(
        &self,
        run_id: &Id,
        reference: &str,
        hash: Option<&str>,
    ) -> Option<Arc<dyn Director>> {
        let _ = run_id;
        self.resolve(reference, hash)
    }

    /// Whether any version of `reference` is held, current or kept.
    fn holds(&self, reference: &str) -> bool;
}

/// The directors an executor holds: current ones and kept versions,
/// resolved by `pickDirector` (§8.3).
#[derive(Clone, Default)]
pub struct Directors {
    current: Vec<Arc<dyn Director>>,
    previous: Vec<Arc<dyn Director>>,
}

impl fmt::Debug for Directors {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let named = |held: &[Arc<dyn Director>]| -> Vec<String> {
            let name = |d: &Arc<dyn Director>| format!("{}@{}", d.director_ref(), d.hash());
            held.iter().map(name).collect()
        };
        f.debug_struct("Directors")
            .field("current", &named(&self.current))
            .field("previous", &named(&self.previous))
            .finish()
    }
}

/// Directors no executor can hold together.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum InvalidDirectors {
    /// Which of two decides a new run is not known. Keep one, and the other
    /// as a previous version.
    #[error(
        "two directors share ref {reference}: {} and {}. Give the one that decides new runs to \
         .director(..), and the older one to .previous(..)",
        hashes[0],
        hashes[1]
    )]
    TwoCurrent {
        /// The ref both have.
        reference: String,
        /// Their versions, in the order they were reached.
        hashes: [String; 2],
    },
    /// No run can name the director.
    #[error("director {reference:?} has no ref a run can name: {problem}")]
    Ref {
        /// The ref as the director gives it.
        reference: String,
        /// What a ref must be that it is not.
        problem: String,
    },
    /// A run's log records the version that decides it, and none is empty.
    #[error("director {reference} has an empty hash")]
    NoHash {
        /// The director's ref.
        reference: String,
    },
    /// A run's log records each module by its name.
    #[error("director {reference} carries two modules named {module}")]
    TwoModules {
        /// The director's ref.
        reference: String,
        /// The name both modules have.
        module: String,
    },
}

debug_in_words!(InvalidDirectors);

fn nameable(director: &dyn Director) -> Result<(), InvalidDirectors> {
    let reference = director.director_ref();
    Name::new(reference).map_err(|error| InvalidDirectors::Ref {
        reference: reference.into(),
        problem: error.to_string(),
    })?;
    if director.hash().is_empty() {
        return Err(InvalidDirectors::NoHash {
            reference: reference.into(),
        });
    }
    let mut met = HashSet::new();
    let mut modules = director.modules().iter().map(|module| module.spec().name());
    match modules.find(|name| !met.insert(*name)) {
        None => Ok(()),
        Some(module) => Err(InvalidDirectors::TwoModules {
            reference: reference.into(),
            module: module.into(),
        }),
    }
}

/// Every director `roots` reach, each version once, breadth first.
fn reached(roots: Vec<Arc<dyn Director>>) -> Result<Vec<Arc<dyn Director>>, InvalidDirectors> {
    let mut found: Vec<Arc<dyn Director>> = Vec::new();
    let mut queue: VecDeque<_> = roots.into();
    while let Some(director) = queue.pop_front() {
        let same = |held: &Arc<dyn Director>| {
            held.director_ref() == director.director_ref() && held.hash() == director.hash()
        };
        if !found.iter().any(same) {
            nameable(director.as_ref())?;
            queue.extend(director.directors().iter().cloned());
            found.push(director);
        }
    }
    Ok(found)
}

impl Directors {
    /// The directors that decide new runs: these and every one they may
    /// spawn, however deep.
    ///
    /// # Errors
    ///
    /// When two of them share a ref, no run could name one, or one carries
    /// two modules of a name.
    pub fn new(current: Vec<Arc<dyn Director>>) -> Result<Self, InvalidDirectors> {
        let current = reached(current)?;
        let mut met: HashMap<&str, &str> = HashMap::new();
        for director in &current {
            let (reference, hash) = (director.director_ref(), director.hash());
            if let Some(first) = met.insert(reference, hash) {
                return Err(InvalidDirectors::TwoCurrent {
                    reference: reference.into(),
                    hashes: [first.into(), hash.into()],
                });
            }
        }
        Ok(Self {
            current,
            previous: Vec::new(),
        })
    }

    /// Holding `previous` too, and every director they may spawn: earlier
    /// versions kept for the runs already under them, several of one ref if
    /// need be. None is given a new run. Called again, it keeps what was
    /// given before too.
    ///
    /// # Errors
    ///
    /// When no run could name one of them, or one carries two modules of a
    /// name.
    pub fn with_previous(self, previous: Vec<Arc<dyn Director>>) -> Result<Self, InvalidDirectors> {
        let mut held = self.previous;
        held.extend(previous);
        Ok(Self {
            previous: reached(held)?,
            ..self
        })
    }

    /// The directors that decide new runs.
    pub fn current(&self) -> impl Iterator<Item = &Arc<dyn Director>> {
        self.current.iter()
    }

    /// The earlier versions kept, and what they may spawn.
    pub fn previous(&self) -> impl Iterator<Item = &Arc<dyn Director>> {
        self.previous.iter()
    }

    fn of_ref<'a>(&'a self, reference: &'a str) -> impl Iterator<Item = &'a Arc<dyn Director>> {
        let held = self.current().chain(self.previous());
        held.filter(move |director| director.director_ref() == reference)
    }
}

impl Resolver for Directors {
    /// The hash held for `hash`, else the current version of `reference`.
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
        let held = hash.and_then(|hash| self.of_ref(reference).find(|d| d.hash() == hash));
        let current = || self.current().find(|d| d.director_ref() == reference);
        held.or_else(current).cloned()
    }

    fn holds(&self, reference: &str) -> bool {
        self.of_ref(reference).next().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::{ModuleError, ModuleEvent, ModuleSpec};

    struct Named {
        reference: &'static str,
        hash: &'static str,
        directors: Vec<Arc<dyn Director>>,
        modules: Vec<Arc<dyn Module>>,
    }

    impl Director for Named {
        fn director_ref(&self) -> &str {
            self.reference
        }

        fn hash(&self) -> &str {
            self.hash
        }

        fn directors(&self) -> &[Arc<dyn Director>] {
            &self.directors
        }

        fn modules(&self) -> &[Arc<dyn Module>] {
            &self.modules
        }

        fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
            Ok(Vec::new())
        }
    }

    struct Empty(ModuleSpec);

    impl Module for Empty {
        fn spec(&self) -> &ModuleSpec {
            &self.0
        }

        fn init(&self) -> Result<Value, ModuleError> {
            Ok(Value::Null)
        }

        fn reduce(&self, _: Value, _: ModuleEvent, _: &RunState) -> Result<Value, ModuleError> {
            Ok(Value::Null)
        }
    }

    fn named(
        reference: &'static str,
        hash: &'static str,
        directors: Vec<Arc<dyn Director>>,
    ) -> Arc<dyn Director> {
        Arc::new(Named {
            reference,
            hash,
            directors,
            modules: Vec::new(),
        })
    }

    #[test]
    fn holds_every_director_its_own_may_spawn() {
        let grandchild = named("grandchild", "1", Vec::new());
        let child = named("child", "1", vec![grandchild]);
        let old = named("root", "1", vec![named("gone", "1", Vec::new())]);
        let directors = Directors::new(vec![named("root", "2", vec![child])])
            .and_then(|directors| directors.with_previous(vec![old]))
            .unwrap();
        for held in ["root", "child", "grandchild", "gone"] {
            assert!(directors.holds(held), "{held}");
        }
        assert_eq!(directors.resolve("root", Some("1")).unwrap().hash(), "1");
        assert!(directors.resolve("gone", None).is_none());
        assert!(!directors.holds("nobody"));
        assert!(format!("{directors:?}").contains("root@2"));
    }

    #[test]
    fn versions_kept_in_two_goes_are_all_kept() {
        let old = |hash| vec![named("root", hash, Vec::new())];
        let directors = Directors::new(old("3"))
            .and_then(|directors| directors.with_previous(old("1")))
            .and_then(|directors| directors.with_previous(old("2")))
            .unwrap();
        for hash in ["1", "2", "3"] {
            assert_eq!(directors.resolve("root", Some(hash)).unwrap().hash(), hash);
        }
    }

    #[test]
    fn a_failure_is_decided_and_anything_else_is_thrown() {
        let director = named("a", "1", Vec::new());
        let at = IsoTime::new("2026-01-01T00:00:00.000Z").unwrap();
        let cause = Cause::Started { at };
        let decided = |error: DirectorError| decided(director.as_ref(), &cause, Err(error));
        let fails = |code: &str| {
            let error = Failure::new(code, "why");
            Ok(vec![Command::Fail { error }])
        };
        assert_eq!(
            decided(Failure::new("out-of-stock", "why").into()),
            fails("out-of-stock")
        );
        for code in UNSERVED_CODES {
            assert_eq!(
                decided(Failure::new(code, "why").into()),
                fails("child-failed")
            );
        }
        let thrown = decided("why".into()).unwrap_err();
        assert_eq!(thrown.code(), Some("director-error"));
        assert_eq!(thrown.message, "director a threw deciding started: why");
    }

    #[test]
    fn refuses_directors_no_run_could_tell_apart_or_name() {
        let child = named("a", "2", Vec::new());
        let twice = Directors::new(vec![
            named("a", "1", Vec::new()),
            named("b", "1", vec![child]),
        ]);
        assert_eq!(
            twice.unwrap_err().to_string(),
            "two directors share ref a: 1 and 2. Give the one that decides new runs to \
             .director(..), and the older one to .previous(..)"
        );
        let unnamed = Directors::new(vec![named("Demo/Agent", "1", Vec::new())]);
        assert!(matches!(unnamed, Err(InvalidDirectors::Ref { .. })));
        let unversioned = Directors::new(vec![named("a", "", Vec::new())]);
        assert!(matches!(unversioned, Err(InvalidDirectors::NoHash { .. })));
        let notes = || -> Arc<dyn Module> {
            Arc::new(Empty(ModuleSpec::builder("notes").build().unwrap()))
        };
        let modules = Directors::new(vec![Arc::new(Named {
            reference: "a",
            hash: "1",
            directors: Vec::new(),
            modules: vec![notes(), notes()],
        })]);
        assert!(matches!(modules, Err(InvalidDirectors::TwoModules { .. })));
    }
}
