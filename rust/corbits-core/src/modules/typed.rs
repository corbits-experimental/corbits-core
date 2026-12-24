//! Modules written over their author's own types.

use std::collections::HashMap;
use std::fmt;
use std::marker::PhantomData;
use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use super::{InvalidModule, Module, ModuleError, ModuleEvent, ModuleOp, ModuleSpec};
use crate::director::Command;
use crate::event::{Call, Failure, Id, Intent, ModuleInput, PortResult};
use crate::shaped::Shaped;
use crate::state::RunState;
use crate::values::{read, written, ValueError, UNEXPECTED};

macro_rules! module_name {
    ($name:ident<$($t:ident),+>) => {
        impl<$($t),+> Clone for $name<$($t),+> {
            fn clone(&self) -> Self {
                *self
            }
        }

        impl<$($t),+> Copy for $name<$($t),+> {}

        impl<$($t),+> fmt::Debug for $name<$($t),+> {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}({self})", stringify!($name))
            }
        }

        impl<$($t),+> fmt::Display for $name<$($t),+> {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}:{}", self.module, self.name)
            }
        }

        impl<$($t),+> $name<$($t),+> {
            /// The name, for the types annotated.
            pub const fn new(module: &'static str, name: &'static str) -> Self {
                let of = PhantomData;
                Self { module, name, of }
            }
        }
    };
}

/// An event of a module by name, with what it says.
pub struct EventName<T> {
    module: &'static str,
    name: &'static str,
    of: PhantomData<fn(T)>,
}
module_name!(EventName<T>);

/// An input of a module by name, with what it says.
pub struct InputName<T> {
    module: &'static str,
    name: &'static str,
    of: PhantomData<fn(T)>,
}
module_name!(InputName<T>);

/// An op of a module by name, with what it takes and what it answers.
pub struct OpName<I, O> {
    module: &'static str,
    name: &'static str,
    of: PhantomData<fn(I) -> O>,
}
module_name!(OpName<I, O>);

impl<T: Serialize> EventName<T> {
    pub(crate) fn append(self, data: &T) -> Result<Command, ValueError> {
        Ok(Command::ModuleEvent {
            module: self.module.into(),
            name: self.name.into(),
            data: written(&self.to_string(), data)?,
        })
    }
}

impl<T> InputName<T> {
    /// The input as it is sent: its id begins with its module's name, so
    /// that no two modules' ids are one.
    pub(crate) fn sent(self, id: &str, data: &Value) -> Value {
        let id = format!("{}:{id}", self.module);
        json!({ "kind": self.kind(), "data": { "inputId": id, "data": data } })
    }

    pub(crate) fn kind(self) -> String {
        format!("input.{self}")
    }
}

impl ModuleInput {
    /// Whether it is the input of this name.
    pub fn is<T>(&self, input: InputName<T>) -> bool {
        self.module.as_str() == input.module && self.name == input.name
    }

    /// What it says.
    ///
    /// # Errors
    ///
    /// When it is another input, or says no `T`.
    pub fn read<T: DeserializeOwned>(&self, input: InputName<T>) -> Result<T, ValueError> {
        if self.is(input) {
            return read(&input.to_string(), &self.data);
        }
        let found = format!("{}:{} came", self.module, self.name);
        Err(ValueError::new(input.to_string(), found))
    }
}

/// What a module's op answered: see [`On::OpReply`](crate::On::OpReply).
#[derive(Clone, Copy, Debug)]
pub struct OpReply<'a> {
    pub(crate) intent: &'a Intent,
    pub(crate) result: &'a PortResult<Value>,
}

impl<'a> OpReply<'a> {
    /// The call it answers.
    pub fn intent(&self) -> &'a Intent {
        self.intent
    }

    /// The answer as the log holds it.
    pub fn raw(&self) -> Result<&'a Value, &'a Failure> {
        self.result.as_ref()
    }

    /// Whether `op` answered.
    pub fn is<I, O>(&self, op: OpName<I, O>) -> bool {
        op.called_by(self.intent)
    }

    /// What `op` answered, or why it did not.
    ///
    /// # Errors
    ///
    /// The op's own failure, or `unexpected-output` when another op answered
    /// or it gave no `O`.
    pub fn read<I, O: DeserializeOwned>(&self, op: OpName<I, O>) -> Result<O, Failure> {
        if self.is(op) {
            return op.answered(self.result);
        }
        let message = format!("{} answered, not {op}", self.intent.call.name());
        Err(Failure::new(UNEXPECTED, message))
    }
}

impl<I, O> OpName<I, O> {
    /// The module the op is of.
    pub fn module(self) -> &'static str {
        self.module
    }

    /// The op's own name.
    pub fn as_str(self) -> &'static str {
        self.name
    }

    pub(crate) fn called_by(self, intent: &Intent) -> bool {
        matches!(&intent.call, Call::Module { module, op, .. }
            if module.as_str() == self.module && *op == self.name)
    }

    pub(crate) fn call(self, key: Option<String>, input: &I) -> Result<Command, ValueError>
    where
        I: Serialize,
    {
        Ok(Command::ModuleCall {
            module: self.module.into(),
            op: self.name.into(),
            input: written(&self.to_string(), input)?,
            key,
            intent_id: None,
        })
    }

    fn answered(self, result: &PortResult<Value>) -> Result<O, Failure>
    where
        O: DeserializeOwned,
    {
        match result {
            PortResult::Ok(output) => read(&self.to_string(), output)
                .map_err(|error| Failure::new(UNEXPECTED, error.to_string())),
            PortResult::Err(failure) => Err(failure.clone()),
        }
    }
}

/// A module by name, with the state it keeps of a run.
pub struct StateName<S> {
    module: &'static str,
    of: PhantomData<fn() -> S>,
}

impl<S> Clone for StateName<S> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<S> Copy for StateName<S> {}

impl<S> StateName<S> {
    /// The module's name, for the type annotated.
    pub const fn new(module: &'static str) -> Self {
        let of = PhantomData;
        Self { module, of }
    }

    /// The module's state in `run`.
    ///
    /// # Errors
    ///
    /// When the run declares no such module, or was folded without it, or
    /// the module reads nothing of the version it was written under: there is
    /// a state, and it is not known here.
    pub(crate) fn read(self, run: &RunState) -> Result<S, ValueError>
    where
        S: DeserializeOwned,
    {
        let of = format!("the state of module {}", self.module);
        match run.modules.get(self.module) {
            None if run.declares(self.module) => Err(ValueError::new(
                of,
                "is not held: the run was read without it",
            )),
            None => Err(ValueError::new(
                of,
                "there is none: the run's director declares no such module, \
                 which .module(..) or modules() does",
            )),
            Some(held) if held.unread.is_some() => Err(ValueError::new(
                of,
                "is of a version of the module that is not read here",
            )),
            Some(held) if held.absent => Err(ValueError::new(
                of,
                "is not whole: a value of its events was erased",
            )),
            Some(held) => read(&of, &held.state),
        }
    }
}

impl RunState {
    /// The state a module keeps of the run.
    ///
    /// # Errors
    ///
    /// When the run's director declares no such module, or the run was read
    /// without it or is of a version of it that is not read here.
    pub fn module_state<S: DeserializeOwned>(&self, of: StateName<S>) -> Result<S, ValueError> {
        of.read(self)
    }
}

/// What a reducer is told of an op.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum OpEvent<'a, I, O> {
    /// It was called.
    Asked {
        /// What the answer will be of.
        intent_id: &'a Id,
        /// What it was called with.
        input: I,
    },
    /// It answered, or could not.
    Answered {
        /// The call it answers.
        intent_id: &'a Id,
        /// What it gave.
        result: Result<O, Failure>,
    },
}

type Reduce<S> = dyn Fn(&mut S, &ModuleEvent<'_>) -> Result<(), ModuleError> + Send + Sync;

/// A [`Module`] made of a state and a function for each of its events, ops
/// and inputs. The shapes are those of the functions' types, so what is
/// declared and what is read cannot differ.
///
/// ```
/// use corbits_core::modules::{EventName, ModuleOf, StateName};
/// use corbits_core::Shaped;
/// use serde::{Deserialize, Serialize};
///
/// #[derive(Default, Serialize, Deserialize)]
/// struct Notes(Vec<String>);
/// #[derive(Serialize, Deserialize, Shaped)]
/// struct Note { text: String }
///
/// const NOTES: StateName<Notes> = StateName::new("notes");
/// const NOTED: EventName<Note> = EventName::new("notes", "noted");
///
/// let notes = ModuleOf::new(NOTES, 1)
///     .event(NOTED, |notes, note| notes.0.push(note.text))
///     .build()?;
/// # Ok::<(), corbits_core::modules::InvalidModule>(())
/// ```
///
/// A module that reads the events of its older versions, whose types are
/// others, implements [`Module`] by hand.
#[must_use = "a module is one once it is built"]
pub struct ModuleOf<S> {
    spec: super::ModuleSpecBuilder,
    module: &'static str,
    stray: Option<String>,
    each: HashMap<&'static str, Box<Reduce<S>>>,
}

impl<S> ModuleOf<S>
where
    S: Default + Serialize + DeserializeOwned + Send + Sync + 'static,
{
    /// A module of this version with no events, ops or inputs yet, whose
    /// state is first its `Default`.
    pub fn new(state: StateName<S>, version: u64) -> Self {
        Self {
            spec: ModuleSpec::builder(state.module).version(version),
            module: state.module,
            stray: None,
            each: HashMap::new(),
        }
    }

    fn with(mut self, module: &str, name: &'static str, reduce: Box<Reduce<S>>) -> Self {
        if module != self.module {
            self.stray = Some(format!("{module}:{name}"));
        }
        self.each.insert(name, reduce);
        self
    }

    /// With an event a director may append, and what it does to the state.
    pub fn event<T>(
        mut self,
        event: EventName<T>,
        reduce: impl Fn(&mut S, T) + Send + Sync + 'static,
    ) -> Self
    where
        T: Shaped + DeserializeOwned + 'static,
    {
        self.spec = self.spec.event(event.name, T::shape());
        let run = move |state: &mut S, happened: &ModuleEvent<'_>| {
            if let ModuleEvent::Decision { data, .. } = happened {
                reduce(
                    state,
                    read(&event.to_string(), data).map_err(ModuleError::new)?,
                );
            }
            Ok(())
        };
        self.with(event.module, event.name, Box::new(run))
    }

    /// With an input a run may take, and what it does to the state.
    pub fn input<T>(
        mut self,
        input: InputName<T>,
        reduce: impl Fn(&mut S, T) + Send + Sync + 'static,
    ) -> Self
    where
        T: Shaped + DeserializeOwned + 'static,
    {
        self.spec = self.spec.input(input.name, T::shape());
        let run = move |state: &mut S, happened: &ModuleEvent<'_>| {
            if let ModuleEvent::Input { data, .. } = happened {
                reduce(
                    state,
                    read(&input.to_string(), data).map_err(ModuleError::new)?,
                );
            }
            Ok(())
        };
        self.with(input.module, input.name, Box::new(run))
    }

    /// With an op a director may call, and what its calls and answers do to
    /// the state. A call a crash cut short is recorded `interrupted`: see
    /// [`idempotent_op`](Self::idempotent_op) for one that may be made again.
    pub fn op<I, O>(
        self,
        op: OpName<I, O>,
        reduce: impl Fn(&mut S, OpEvent<'_, I, O>) + Send + Sync + 'static,
    ) -> Self
    where
        I: Shaped + DeserializeOwned + 'static,
        O: Shaped + DeserializeOwned + 'static,
    {
        self.with_op(op, ModuleOp::new(I::shape(), O::shape()), reduce)
    }

    /// With an op whose adapter makes the effect once for one
    /// [`key`](crate::ports::driven::PortContext::key), so a crashed call is made again.
    pub fn idempotent_op<I, O>(
        self,
        op: OpName<I, O>,
        reduce: impl Fn(&mut S, OpEvent<'_, I, O>) + Send + Sync + 'static,
    ) -> Self
    where
        I: Shaped + DeserializeOwned + 'static,
        O: Shaped + DeserializeOwned + 'static,
    {
        self.with_op(
            op,
            ModuleOp::new(I::shape(), O::shape()).idempotent(),
            reduce,
        )
    }

    fn with_op<I, O>(
        mut self,
        op: OpName<I, O>,
        declared: ModuleOp,
        reduce: impl Fn(&mut S, OpEvent<'_, I, O>) + Send + Sync + 'static,
    ) -> Self
    where
        I: DeserializeOwned + 'static,
        O: DeserializeOwned + 'static,
    {
        self.spec = self.spec.op(op.name, declared);
        let run = move |state: &mut S, happened: &ModuleEvent<'_>| {
            match happened {
                ModuleEvent::Intent {
                    intent_id, input, ..
                } => {
                    let input = read(&op.to_string(), input).map_err(ModuleError::new)?;
                    reduce(state, OpEvent::Asked { intent_id, input });
                }
                ModuleEvent::Outcome {
                    intent_id, result, ..
                } => {
                    let result = op.answered(result);
                    reduce(state, OpEvent::Answered { intent_id, result });
                }
                _ => {}
            }
            Ok(())
        };
        self.with(op.module, op.name, Box::new(run))
    }

    /// The module, checked whole.
    ///
    /// # Errors
    ///
    /// As [`ModuleSpecBuilder::build`](super::ModuleSpecBuilder::build), and
    /// for a name of another module.
    pub fn build(self) -> Result<Arc<dyn Module>, InvalidModule> {
        if let Some(stray) = self.stray {
            return Err(InvalidModule {
                module: self.module.into(),
                problem: format!("{stray} is of another module"),
            });
        }
        let (spec, each) = (self.spec.build()?, self.each);
        Ok(Arc::new(Built { spec, each }))
    }
}

struct Built<S> {
    spec: ModuleSpec,
    each: HashMap<&'static str, Box<Reduce<S>>>,
}

impl<S> Module for Built<S>
where
    S: Default + Serialize + DeserializeOwned + Send + Sync + 'static,
{
    fn spec(&self) -> &ModuleSpec {
        &self.spec
    }

    fn init(&self) -> Result<Value, ModuleError> {
        written("the first state", &S::default()).map_err(ModuleError::new)
    }

    fn reduce(
        &self,
        state: Value,
        event: ModuleEvent<'_>,
        _: &RunState,
    ) -> Result<Value, ModuleError> {
        let Some(reduce) = self.each.get(event.name()) else {
            return Ok(state);
        };
        let mut held: S = read("the state", &state).map_err(ModuleError::new)?;
        reduce(&mut held, &event)?;
        written("the state", &held).map_err(ModuleError::new)
    }
}
