//! Modules (§3.8): a name, a version and the shapes of its kinds, with a
//! state folded beside the kernel's, and a run read with the modules held.

mod shape;
mod spec;
mod typed;

use std::borrow::Cow;
use std::error::Error;
use std::fmt;

use serde_json::Value;

pub use shape::{ObjectShape, Shape, UnreadSchema};
pub use spec::{InvalidModule, ModuleOp, ModuleSpec, ModuleSpecBuilder};
pub use typed::{EventName, InputName, ModuleOf, OpEvent, OpName, OpReply, StateName};

use crate::blobs::spill::{absent_values, AbsentValue};
use crate::event::kind::{classify, Class, KindOf};
use crate::event::shapes::ModuleRef;
use crate::event::text::Principal;
use crate::event::{
    parse_event, Answer, Call, Decision, Event, Failure, Id, InputId, ParseError, Payload,
    PortResult, FORMAT,
};
use crate::executor::guard::caught;
use crate::in_words::{debug_in_words, in_words};
use crate::json::to_json;
use crate::state::Shared;
use crate::state::{reduce, ModuleState, RunState};

/// A module's event as its reducer sees it, taken out of the wrapper the
/// kernel records it in. `name` is the event's, op's or input's own, without
/// the module's, and `version` the one the run declares.
#[derive(Clone, Copy, Debug, PartialEq)]
#[non_exhaustive]
pub enum ModuleEvent<'a> {
    /// A director appended an event of the module.
    Decision {
        /// The event's local name.
        name: &'a str,
        /// The version of the module it was written under.
        version: u64,
        /// What the director gave with it.
        data: &'a Value,
    },
    /// An op was called.
    Intent {
        /// The op's local name.
        name: &'a str,
        /// The version of the module it was written under.
        version: u64,
        /// What the op's outcome will answer to.
        intent_id: &'a Id,
        /// What the op is called with.
        input: &'a Value,
    },
    /// An op answered.
    Outcome {
        /// The op's local name.
        name: &'a str,
        /// The version of the module it was written under.
        version: u64,
        /// The intent it answers.
        intent_id: &'a Id,
        /// The op's output, or why it has none.
        result: &'a PortResult<Value>,
    },
    /// The run took an input of the module.
    Input {
        /// The input's local name.
        name: &'a str,
        /// The version of the module it was taken under.
        version: u64,
        /// `<module>:<id>`, the id its source gave it.
        input_id: &'a InputId,
        /// Who sent it, when the node said.
        principal: Option<&'a Principal>,
        /// What the input says.
        data: &'a Value,
    },
}

impl<'a> ModuleEvent<'a> {
    /// `payload` as the reducer of its module sees it, under the version
    /// `version` answers for that module's name, or `None` for a payload of
    /// the kernel's or of a module with no version.
    fn of(payload: &'a Payload, version: impl FnOnce(&str) -> Option<u64>) -> Option<Self> {
        Some(match payload {
            Payload::ModuleDecision(decision) => Self::Decision {
                name: &decision.name,
                version: version(&decision.module)?,
                data: &decision.data,
            },
            Payload::Intent(intent) => match &intent.call {
                Call::Kernel(_) => return None,
                Call::Module {
                    module, op, input, ..
                } => Self::Intent {
                    name: op,
                    version: version(module)?,
                    intent_id: &intent.intent_id,
                    input,
                },
            },
            Payload::Outcome(outcome) => match &outcome.answer {
                Answer::Kernel(_) => return None,
                Answer::Module { module, op, result } => Self::Outcome {
                    name: op,
                    version: version(module)?,
                    intent_id: &outcome.intent_id,
                    result,
                },
            },
            Payload::ModuleInput(input) => Self::Input {
                name: &input.name,
                version: version(&input.module)?,
                input_id: &input.input_id,
                principal: input.principal.as_ref(),
                data: &input.data,
            },
            Payload::Decision(_) | Payload::Input(_) => return None,
        })
    }

    /// Which of the four classes the event is of.
    pub fn class(&self) -> Class {
        match self {
            ModuleEvent::Decision { .. } => Class::Decision,
            ModuleEvent::Intent { .. } => Class::Intent,
            ModuleEvent::Outcome { .. } => Class::Outcome,
            ModuleEvent::Input { .. } => Class::Input,
        }
    }

    /// The local name, without the module's.
    pub fn name(&self) -> &'a str {
        match self {
            ModuleEvent::Decision { name, .. }
            | ModuleEvent::Intent { name, .. }
            | ModuleEvent::Outcome { name, .. }
            | ModuleEvent::Input { name, .. } => name,
        }
    }

    /// The version of the module the run declared when it was written, one the
    /// module is or reads.
    pub fn version(&self) -> u64 {
        match self {
            ModuleEvent::Decision { version, .. }
            | ModuleEvent::Intent { version, .. }
            | ModuleEvent::Outcome { version, .. }
            | ModuleEvent::Input { version, .. } => *version,
        }
    }
}

/// Why a module's own code failed. It is made of any error, or of words:
/// `?` takes a string and a `serde_json` error as they are.
#[derive(thiserror::Error)]
#[error(transparent)]
pub struct ModuleError(Box<dyn Error + Send + Sync>);

debug_in_words!(ModuleError);

impl ModuleError {
    /// Wraps any error, or words.
    pub fn new(error: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        Self(error.into())
    }
}

impl From<String> for ModuleError {
    fn from(message: String) -> Self {
        Self::new(message)
    }
}

impl From<&str> for ModuleError {
    fn from(message: &str) -> Self {
        Self::new(message)
    }
}

impl From<serde_json::Error> for ModuleError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(error)
    }
}

/// Which module's code failed, and how.
#[derive(thiserror::Error)]
#[error("module {module}: {source}")]
#[non_exhaustive]
pub struct ModuleFailed {
    /// The module's name.
    pub module: String,
    /// What its code answered, or the words it panicked with.
    pub source: ModuleError,
}

debug_in_words!(ModuleFailed);

/// A module as a reader holds it: what it declares, and how the state it
/// keeps of a run is made of the run's events.
///
/// `init` and `reduce` are pure, so every reader of a log makes the same
/// state of it. One that panics is taken as one that failed, unless the
/// program aborts on a panic.
pub trait Module: Send + Sync {
    /// What it declares, the same each time.
    fn spec(&self) -> &ModuleSpec;

    /// The state before any event of the module.
    fn init(&self) -> Result<Value, ModuleError>;

    /// The state after `event`, given the one before it. `kernel` is the
    /// run's state with the event folded in. It holds no state of this
    /// module while the call lasts: that is `state`.
    fn reduce(
        &self,
        state: Value,
        event: ModuleEvent<'_>,
        kernel: &RunState,
    ) -> Result<Value, ModuleError>;
}

/// What the module's code answers, a panic of it as an error.
fn guarded<T>(
    module: &dyn Module,
    code: impl FnOnce() -> Result<T, ModuleError>,
) -> Result<T, ModuleFailed> {
    let answered = caught(code).unwrap_or_else(|panicked| Err(ModuleError::new(panicked)));
    answered.map_err(|source| ModuleFailed {
        module: module.spec().name().into(),
        source,
    })
}

/// A run's log read with some modules.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct RunRead {
    /// The run through its last event, each held module's state in
    /// [`RunState::modules`].
    pub state: RunState,
    /// Every module a director of the run declared that none held reads.
    pub unknown: Vec<ModuleRef>,
    /// Every value the log's blobs name that its events do not hold.
    pub absent: Vec<AbsentValue>,
}

impl RunState {
    /// A module's state: its first one until the run holds any of it, and
    /// for a run that never declared the module.
    ///
    /// It stays the first one for a run written under a version the module
    /// does not read, or with a value of one of its events gone. The entry
    /// of the module in [`RunState::modules`] says which, in `unread` and
    /// `absent`.
    ///
    /// # Errors
    ///
    /// When the run declares the module and was read without it, so what the
    /// module made of it is not known here, or when `init` fails.
    pub fn module(&self, module: &dyn Module) -> Result<Cow<'_, Value>, ModuleFailed> {
        match self.modules.get(module.spec().name()) {
            Some(held) => Ok(Cow::Borrowed(&held.state)),
            None if self.declares(module.spec().name()) => Err(ModuleFailed {
                module: module.spec().name().into(),
                source: "the run declares it, and was read without it".into(),
            }),
            None => guarded(module, || module.init()).map(Cow::Owned),
        }
    }

    /// Whether the director that decides the run declares the module.
    pub(crate) fn declares(&self, module: &str) -> bool {
        let mut declared = self.status.modules.iter().flatten();
        declared.any(|declared| declared.name.as_str() == module)
    }
}

/// Why a log could not be read.
#[derive(thiserror::Error)]
#[non_exhaustive]
pub enum ReadRunError {
    /// The log is of a format, or holds a kind, this reader does not know:
    /// `unsupported-format` or `unknown-kind`.
    #[error("{}", .0.message)]
    Refused(Failure),
    /// An event is none the protocol knows.
    #[error("{}{source}", seq.map(|seq| format!("seq {seq}: ")).unwrap_or_default())]
    Malformed {
        /// The event's `seq`, when it has one.
        seq: Option<u64>,
        /// What about it is not the protocol's.
        source: ParseError,
    },
    /// The code of a module the reader holds failed.
    #[error(transparent)]
    Module(#[from] ModuleFailed),
}

/// In words, a refusal with its code. The text is for people, and may change in
/// any release.
impl fmt::Debug for ReadRunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused(why) => fmt::Debug::fmt(why, f),
            error => in_words(f, error),
        }
    }
}

impl From<Failure> for ReadRunError {
    fn from(refusal: Failure) -> Self {
        ReadRunError::Refused(refusal)
    }
}

fn parse(event: &Value) -> Result<Event, ReadRunError> {
    parse_event(event.clone()).map_err(|source| ReadRunError::Malformed {
        seq: event["seq"].as_u64(),
        source,
    })
}

/// The modules a `director.resolved` declares.
fn resolved_modules(event: &Event) -> Vec<ModuleRef> {
    match &event.payload {
        Payload::Decision(Decision::DirectorResolved(resolved)) => {
            resolved.modules.clone().unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// Every kind is the kernel's or of a module the run declares by then;
/// answers the modules it declared.
fn declared(events: &[Value]) -> Result<Vec<ModuleRef>, ReadRunError> {
    let mut current: Vec<ModuleRef> = Vec::new();
    let mut all: Vec<ModuleRef> = Vec::new();
    for event in events {
        let seq = &event["seq"];
        let v = &event["v"];
        // `1.0` is the number `1`, as `parse_event` reads it.
        #[allow(clippy::cast_precision_loss, reason = "a format is a small number")]
        if v.as_f64() != Some(FORMAT as f64) {
            let message = format!("seq {seq}: format {v}, and this reader reads up to {FORMAT}");
            return Err(Failure::new("unsupported-format", message).into());
        }
        let kind = event["kind"].as_str().unwrap_or_default();
        if kind == "director.resolved" {
            current = resolved_modules(&parse(event)?);
            for module in &current {
                if !all.contains(module) {
                    all.push(module.clone());
                }
            }
        }
        let known = match classify(kind) {
            KindOf::Kernel(_) => true,
            KindOf::Module { module, .. } => current.iter().any(|held| *held.name == *module),
            KindOf::Unknown => false,
        };
        if !known {
            let message = format!(
                "seq {seq}: {kind} is neither a kernel kind nor a kind of a module the run declares"
            );
            return Err(Failure::new("unknown-kind", message).into());
        }
    }
    Ok(all)
}

/// `readRun`: a log folded with the modules a reader holds, its events in
/// order from the first.
///
/// # Errors
///
/// When an event is of a format or a kind this reader does not know, or is
/// malformed, or the code of a held module fails.
pub fn read_run(log: &[Value], modules: &[&dyn Module]) -> Result<RunRead, ReadRunError> {
    let mut unknown = declared(log)?;
    unknown.retain(|module| {
        let reads = |held: &&dyn Module| {
            held.spec().name() == module.name.as_str() && held.spec().reads_version(module.version)
        };
        !modules.iter().any(reads)
    });
    let mut state = RunState::default();
    for value in log {
        reduce_with(&mut state, modules, &parse(value)?)?;
    }
    Ok(RunRead {
        state,
        unknown,
        absent: absent_values(log),
    })
}

/// Folds an event into the kernel's views and the state of the module it is
/// of.
///
/// # Errors
///
/// When the module's code fails. `state` is then half folded, and of no use.
pub fn reduce_with(
    state: &mut RunState,
    modules: &[&dyn Module],
    event: &Event,
) -> Result<(), ModuleFailed> {
    reduce(state, event);
    if let Payload::Decision(Decision::DirectorResolved(_)) = &event.payload {
        return declare(state, modules);
    }
    let status = state.status.clone();
    let mut held = None;
    let view = ModuleEvent::of(&event.payload, |name| {
        held = modules.iter().find(|held| held.spec().name() == name);
        let mut declared = status.modules.iter().flatten();
        let declared = declared.find(|declared| declared.name.as_str() == name);
        declared.map(|declared| declared.version)
    });
    let (Some(module), Some(view)) = (held, view) else {
        return Ok(());
    };
    let name = module.spec().name();
    let kept = state.modules.get(name);
    if kept.is_some_and(|kept| kept.unread.is_some() || kept.absent) {
        return Ok(());
    }
    // Only an event that names blobs can miss a value.
    let absent = event.blobs.is_some() && !absent_values(&[to_json(event)]).is_empty();
    // Taken out rather than copied, so a state that grows with the log is
    // not copied at each of its events.
    let kept = state.modules.edit().remove(name).filter(|_| !absent);
    let (current, mut received) = match kept {
        Some(kept) => (kept.state.into_inner(), kept.received),
        None => (guarded(*module, || module.init())?, Shared::default()),
    };
    if let (Payload::ModuleInput(input), false) = (&event.payload, absent) {
        received.edit().push(input.clone().into());
    }
    let next = if absent {
        current
    } else {
        guarded(*module, || module.reduce(current, view, state))?
    };
    let next = ModuleState {
        state: next.into(),
        unread: None,
        absent,
        received,
    };
    state.modules.edit().insert(name.into(), next);
    Ok(())
}

/// Folds what a director is about to record into the state of its module, so
/// that the rest of the decision reads it. What the executor would refuse, or
/// the reducer pass over, is left as it is.
///
/// # Errors
///
/// When the module's code fails, as it would once the event is recorded.
/// `state` is then without the module's, and of no use.
pub(crate) fn record_in(
    state: &mut RunState,
    module: &dyn Module,
    event: &str,
    data: &Value,
) -> Result<(), ModuleFailed> {
    let (spec, name) = (module.spec(), module.spec().name());
    let is_event = |shape: &Shape| shape.issues(data).is_empty();
    let is_read = |kept: &&ModuleState| kept.unread.is_none() && !kept.absent;
    let mut declared = state.status.modules.iter().flatten();
    let declared = declared.find(|declared| declared.name.as_str() == name);
    let Some(version) = declared.map(|declared| declared.version) else {
        return Ok(());
    };
    if !spec.events().get(event).is_some_and(is_event)
        || state.modules.get(name).filter(is_read).is_none()
    {
        return Ok(());
    }
    let Some(kept) = state.modules.edit().remove(name) else {
        return Ok(());
    };
    let recorded = ModuleEvent::Decision {
        name: event,
        version,
        data,
    };
    let current = kept.state.into_inner();
    let next = guarded(module, || module.reduce(current, recorded, state))?;
    let next = ModuleState {
        state: next.into(),
        unread: None,
        absent: false,
        received: kept.received,
    };
    state.modules.edit().insert(name.into(), next);
    Ok(())
}

/// Each module held has its first state from where the run declares it. One
/// that does not read the version declared keeps that for the rest of the
/// log.
fn declare(state: &mut RunState, modules: &[&dyn Module]) -> Result<(), ModuleFailed> {
    let status = state.status.clone();
    for declared in status.modules.iter().flatten() {
        let name = declared.name.as_str();
        let Some(module) = modules.iter().find(|held| held.spec().name() == name) else {
            continue;
        };
        let reads = module.spec().reads_version(declared.version);
        let kept = state.modules.get(name);
        if kept.is_some_and(|kept| reads || kept.unread.is_some()) {
            continue;
        }
        let first = ModuleState {
            state: guarded(*module, || module.init())?.into(),
            unread: (!reads).then_some(declared.version),
            absent: false,
            received: Shared::default(),
        };
        state.modules.edit().insert(name.into(), first);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests;
