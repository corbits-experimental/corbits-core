//! Names that know their types. One is declared once, as a `const`, and is
//! then what the caller, the director and the tool all say, so a value that
//! does not fit does not compile.

use std::fmt;
use std::marker::PhantomData;
use std::num::NonZeroU64;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Number, Value};

use crate::child::parent_of;
use crate::event::decision::{StepCompleted, StepStarted};
use crate::event::input::{ChildEnd, ChildStatus};
use crate::event::shapes::{Object, Ref, ResultContent, ToolCall, ToolResult};
use crate::event::{Decision, Failure, Id};
use crate::in_words::debug_in_words;
use crate::readers::result_text;
use crate::refs::{json_ref, read_ref};
use crate::state::RunState;

/// Why a value does not go into a run or come out of one as the type asked
/// for. It says what the value was of, and where in it the problem is.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{of}: {problem}")]
pub struct ValueError {
    of: String,
    problem: String,
}

debug_in_words!(ValueError);

impl ValueError {
    pub(crate) fn new(of: impl Into<String>, problem: impl fmt::Display) -> Self {
        let (of, problem) = (of.into(), problem.to_string());
        Self { of, problem }
    }
}

/// What a reply that is no value of the type asked for is refused as: not
/// `invalid-output`, which is the executor's to say.
pub(crate) const UNEXPECTED: &str = "unexpected-output";

/// The code of what fails since a person said no.
pub const DENIED: &str = "denied";

/// The last integer before which a double holds every one.
const MOST: u64 = 1 << 53;

/// Every number of a log is a double, so one that is none would change on
/// its way through it.
fn inexact(value: &Value) -> Option<&Number> {
    match value {
        Value::Number(n) => {
            let past = n.as_u64().is_some_and(|n| n > MOST)
                || n.as_i64().is_some_and(|n| n.unsigned_abs() > MOST);
            past.then_some(n)
        }
        Value::Array(items) => items.iter().find_map(inexact),
        Value::Object(fields) => fields.values().find_map(inexact),
        _ => None,
    }
}

/// `value` as the log will hold it, its keys sorted: a decision that is made
/// again must be the same, and each `HashMap` has an order of its own.
pub(crate) fn written<T: Serialize + ?Sized>(of: &str, value: &T) -> Result<Value, ValueError> {
    let mut value = serde_json::to_value(value).map_err(|error| ValueError::new(of, error))?;
    value.sort_all_objects();
    match inexact(&value) {
        None => Ok(value),
        Some(n) => {
            let problem = format!("{n} is past 2^53, where a log's numbers round: send it as text");
            Err(ValueError::new(of, problem))
        }
    }
}

/// `value` as an event holds it by reference: text as text, all else as JSON.
pub(crate) fn as_ref<T: Serialize + ?Sized>(of: &str, value: &T) -> Result<Ref, ValueError> {
    Ok(match written(of, value)? {
        Value::String(text) => Ref::text(&text),
        value => json_ref(&value),
    })
}

/// `value` as a `T`, or where in it the problem is.
pub(crate) fn read<T: DeserializeOwned>(of: &str, value: &Value) -> Result<T, ValueError> {
    serde_path_to_error::deserialize(value).map_err(|error| ValueError::new(of, error))
}

/// The arguments of a call as an `A`: none are `()` too.
pub(crate) fn read_arguments<A: DeserializeOwned>(
    of: &str,
    arguments: &Object,
) -> Result<A, ValueError> {
    let read_as = read(of, &Value::Object(arguments.clone()));
    if arguments.is_empty() {
        return read_as.or_else(|why| read(of, &Value::Null).map_err(|_| why));
    }
    read_as
}

/// The JSON in a text: the text as it is, or what the one fence it is put in
/// holds, as a model likes to answer.
pub(crate) fn json_in(text: &str) -> Option<Value> {
    let fenced = || {
        let inner = text.trim().strip_prefix("```")?.strip_suffix("```")?;
        let inner = inner.strip_prefix("json").unwrap_or(inner);
        serde_json::from_str(inner).ok()
    };
    serde_json::from_str(text).ok().or_else(fenced)
}

/// `value` as a `T`, or, for a text that is none, the [JSON in it](json_in): a
/// model and a tool that answer no object are recorded as text.
pub(crate) fn read_text<T: DeserializeOwned>(of: &str, value: &Value) -> Result<T, ValueError> {
    read(of, value).or_else(|no| match value {
        Value::String(text) => read(of, &json_in(text).ok_or(no)?),
        _ => Err(no),
    })
}

/// What a reference holds, as a `T`; one that is not there is `null`.
fn read_out<T: DeserializeOwned>(of: &str, held: Option<&Ref>) -> Result<T, ValueError> {
    let value = held.map_or(Ok(Value::Null), |held| read_ref(&held.reference));
    read(of, &value.map_err(|error| ValueError::new(of, error))?)
}

macro_rules! typed_name {
    ($name:ident<$($t:ident),+>) => {
        // By hand: a derive would ask the same of the types.
        impl<$($t),+> Clone for $name<$($t),+> {
            fn clone(&self) -> Self {
                *self
            }
        }

        impl<$($t),+> Copy for $name<$($t),+> {}

        impl<$($t),+> fmt::Debug for $name<$($t),+> {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}({})", stringify!($name), self.name)
            }
        }

        impl<$($t),+> $name<$($t),+> {
            /// The name, for the types annotated.
            pub const fn new(name: &'static str) -> Self {
                let of = PhantomData;
                Self { name, of }
            }

            /// The name alone.
            pub const fn as_str(self) -> &'static str {
                self.name
            }
        }
    };
}
pub(crate) use typed_name;

/// A tool by name, with its arguments and what it answers: `()` for a tool
/// that takes none, or answers nothing.
///
/// ```
/// use corbits_core::ToolName;
/// # struct Charge; struct Payment;
/// const CHARGE: ToolName<Charge, Payment> = ToolName::new("charge");
/// ```
pub struct ToolName<A, O> {
    name: &'static str,
    of: PhantomData<fn(&A) -> O>,
}

typed_name!(ToolName<A, O>);

impl<A, O> From<&'static str> for ToolName<A, O> {
    fn from(name: &'static str) -> Self {
        Self::new(name)
    }
}

impl<A, O> fmt::Display for ToolName<A, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(self.name)
    }
}

impl<A: Serialize, O> ToolName<A, O> {
    pub(crate) fn arguments(self, arguments: &A) -> Result<Object, ValueError> {
        let of = format!("the arguments of {}", self.name);
        match written(&of, arguments)? {
            Value::Object(arguments) => Ok(arguments),
            // `()`, for a tool that takes none.
            Value::Null => Ok(Object::new()),
            _ => Err(ValueError::new(of, "must be a JSON object, as a struct is")),
        }
    }
}

impl<A, O> AsRef<str> for ToolName<A, O> {
    fn as_ref(&self) -> &str {
        self.name
    }
}

/// A director by its ref, with what a run of it takes and what it gives, for
/// whoever starts one without holding the director itself: a workflow that
/// has it as a [child](crate::Flow::child), or a process that
/// [works on no run](crate::Runs::start).
///
/// ```
/// use corbits_core::DirectorName;
/// # struct Brief;
/// const WRITER: DirectorName<Brief, String> = DirectorName::new("writer");
/// ```
pub struct DirectorName<I, O = String> {
    name: &'static str,
    of: PhantomData<fn(&I) -> O>,
}

typed_name!(DirectorName<I, O>);

/// So that `Agent::new(WRITER)` and `Workflow::new(ORDER, ..)` take the name
/// that whoever starts it says.
impl<I, O> From<DirectorName<I, O>> for String {
    fn from(name: DirectorName<I, O>) -> Self {
        name.name.into()
    }
}

impl<I, O> AsRef<str> for DirectorName<I, O> {
    fn as_ref(&self) -> &str {
        self.name
    }
}

/// A signal by name, with what it says.
///
/// ```
/// use corbits_core::SignalName;
/// # struct Payment;
/// const PAID: SignalName<Payment> = SignalName::new("paid");
/// ```
pub struct SignalName<T = Value> {
    name: &'static str,
    of: PhantomData<fn() -> T>,
}

typed_name!(SignalName<T>);

impl<T> AsRef<str> for SignalName<T> {
    fn as_ref(&self) -> &str {
        self.name
    }
}

/// A signal that came: see [`On::Signal`](crate::On::Signal).
#[derive(Clone, Copy, Debug)]
pub struct SignalReply<'a> {
    pub(crate) name: &'a str,
    pub(crate) correlation_id: Option<&'a str>,
    pub(crate) payload: &'a Value,
}

impl<'a> SignalReply<'a> {
    /// What the log holds of it.
    pub fn raw(&self) -> &'a Value {
        self.payload
    }

    /// The id that says which of several of its name it is.
    pub fn correlation_id(&self) -> Option<&'a str> {
        self.correlation_id
    }

    /// What it says.
    ///
    /// # Errors
    ///
    /// When it is another signal, or says no `T`.
    pub fn read<T: DeserializeOwned>(&self, of: SignalName<T>) -> Result<T, ValueError> {
        let what = format!("signal {}", of.name);
        if self.name == of.name {
            return read(&what, self.payload);
        }
        Err(ValueError::new(what, format!("{} came", self.name)))
    }
}

/// A step by name, with what it gives. A run's state holds no tool's answer
/// once it is decided on, so what a later decision needs of one is recorded
/// under a step. A child's answer it does hold, as
/// [`ChildView::output`](crate::state::ChildView::output).
///
/// ```
/// use corbits_core::StepName;
/// # struct Reservation;
/// const RESERVED: StepName<Reservation> = StepName::new("reserved");
/// ```
pub struct StepName<O> {
    name: &'static str,
    of: PhantomData<fn() -> O>,
}

typed_name!(StepName<O>);

impl<O> StepName<O> {
    pub(crate) fn record(self, output: &O) -> Result<[Decision; 2], ValueError>
    where
        O: Serialize,
    {
        let of = format!("the output of step {}", self.name);
        let step_id = Id::new(self.name).map_err(|error| ValueError::new(&of, error))?;
        let started = StepStarted {
            step_id: step_id.clone(),
            attempt: NonZeroU64::MIN,
            input: json_ref(&Value::Null),
        };
        let completed = StepCompleted::new(step_id, NonZeroU64::MIN, as_ref(&of, output)?);
        Ok([
            Decision::StepStarted(started),
            Decision::StepCompleted(completed),
        ])
    }

    pub(crate) fn output(self, run: &RunState) -> Result<O, ValueError>
    where
        O: DeserializeOwned,
    {
        let of = format!("the output of step {}", self.name);
        let step = run.steps.get(self.name);
        let output = step.and_then(|step| step.output.as_ref());
        let output = output.ok_or_else(|| {
            let problem = "nothing is kept under it yet: run.keep(..) comes first";
            ValueError::new(&of, problem)
        })?;
        read_out(&of, Some(output))
    }
}

/// What a tool answered a call with.
#[derive(Clone, Copy, Debug)]
pub struct ToolReply<'a> {
    pub(crate) call: &'a ToolCall,
    pub(crate) result: Result<&'a ToolResult, &'a Failure>,
}

impl<'a> ToolReply<'a> {
    /// The call answered.
    pub fn call(&self) -> &'a ToolCall {
        self.call
    }

    /// The answer as the log holds it.
    pub fn raw(&self) -> Result<&'a ToolResult, &'a Failure> {
        self.result
    }

    /// What the tool gave, whatever it is, or why it gave nothing.
    pub(crate) fn answer(&self) -> Result<&'a ResultContent, Failure> {
        let result = self.result.map_err(Clone::clone)?;
        if result.pending.is_some() {
            let tool = &self.call.name;
            let message = format!("{tool} waits for an answer from outside the run");
            return Err(Failure::new("pending", message));
        }
        if result.is_error == Some(true) {
            return Err(match &result.error {
                Some(error) => error.into(),
                None => Failure::new("tool-error", result_text(&result.content)),
            });
        }
        Ok(&result.content)
    }

    /// What the tool gave.
    ///
    /// # Errors
    ///
    /// The failure of the call; what the tool says went wrong, coded
    /// `tool-error` unless it gave a code; `pending` when it waits for an
    /// answer from outside the run; or `unexpected-output` when another tool
    /// was called, or it gave no `O`. `?` in a `decide` fails the run with it.
    pub fn read<A, O: DeserializeOwned>(&self, of: ToolName<A, O>) -> Result<O, Failure> {
        if self.call.name != of.name {
            let message = format!("{} was called, not {of}", self.call.name);
            return Err(Failure::new(UNEXPECTED, message));
        }
        let content = self.answer()?;
        let what = format!("the result of {of}");
        let read = match content {
            ResultContent::Text(text) => read_text(&what, &Value::String(text.clone())),
            ResultContent::Structured(object) => read(&what, &Value::Object(object.clone())),
            ResultContent::Blocks(_) => {
                written(&what, content).and_then(|blocks| read(&what, &blocks))
            }
        };
        read.map_err(|error| Failure::new(UNEXPECTED, error.to_string()))
    }
}

/// How a child ended.
#[derive(Clone, Copy, Debug)]
pub struct ChildReply<'a> {
    pub(crate) name: &'a str,
    pub(crate) end: &'a ChildEnd,
}

impl<'a> ChildReply<'a> {
    /// The end as the log holds it.
    pub fn raw(&self) -> &'a ChildEnd {
        self.end
    }

    /// What the child completed with. An agent answers text, which is read as
    /// the JSON in it when `T` is no text.
    ///
    /// # Errors
    ///
    /// The child's own failure, or `child-failed` when it gave none;
    /// `child-cancelled`; or `unexpected-output` for an output that is no `T`. `?`
    /// in a `decide` fails the run with it.
    pub fn read<T: DeserializeOwned>(&self) -> Result<T, Failure> {
        match self.end.status {
            ChildStatus::Completed => {
                let of = format!("the output of child {}", self.name);
                let held = read_out::<Value>(&of, self.end.output.as_ref());
                held.and_then(|value| read_text(&of, &value))
                    .map_err(|error| Failure::new(UNEXPECTED, error.to_string()))
            }
            ChildStatus::Failed => Err((self.end.error.clone()).unwrap_or_else(|| {
                let message = format!("child {} failed and said nothing", self.name);
                Failure::new("child-failed", message)
            })),
            ChildStatus::Cancelled => {
                let message = format!("child {} was cancelled", self.name);
                Err(Failure::new("child-cancelled", message))
            }
        }
    }
}

impl RunState {
    /// What the run was started with, read as a `T`: the payload of its
    /// trigger, or what its parent handed it, alike.
    ///
    /// # Errors
    ///
    /// Why the input is no `T`.
    pub fn input<T: DeserializeOwned>(&self) -> Result<T, ValueError> {
        let of = "the run's input";
        if let Some(link) = parent_of(self) {
            let held: Ref = read(of, link.input)?;
            return read_out(of, Some(&held));
        }
        let trigger = self.status.trigger.as_ref();
        read(of, trigger.map_or(&Value::Null, |trigger| &trigger.payload))
    }

    /// What was kept under `step`: see [`Draft::keep`](crate::Draft::keep).
    ///
    /// # Errors
    ///
    /// When nothing is yet, or something else is.
    pub fn kept<T: DeserializeOwned>(&self, step: StepName<T>) -> Result<T, ValueError> {
        step.output(self)
    }
}
