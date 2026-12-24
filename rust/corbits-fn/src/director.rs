//! A director's `decide` in Rust: what happened to the run comes in, and what
//! to do next goes out.
//!
//! ```
//! use corbits_fn::director::{Arguments, Draft, Failure, On};
//! use serde::{Deserialize, Serialize};
//!
//! #[derive(Deserialize)]
//! struct Order {
//!     item: String,
//!     cents: u32,
//! }
//!
//! #[derive(Serialize)]
//! struct Reserve {
//!     item: String,
//! }
//!
//! impl Arguments for Reserve {
//!     type Output = Reservation;
//!     const NAME: &'static str = "reserve";
//! }
//!
//! #[derive(Deserialize)]
//! struct Reservation {
//!     id: String,
//! }
//!
//! #[derive(Serialize)]
//! struct Charge {
//!     reservation: String,
//!     cents: u32,
//! }
//!
//! impl Arguments for Charge {
//!     type Output = String;
//!     const NAME: &'static str = "charge";
//! }
//!
//! fn decide(run: &mut Draft) -> Result<(), Failure> {
//!     match run.on() {
//!         On::Started => {
//!             let Order { item, .. } = run.input()?;
//!             run.call(Reserve { item });
//!         }
//!         On::ToolReply(Reserve::NAME, reply) => {
//!             let Reservation { id } = reply.read(Reserve::TOOL)?;
//!             let Order { cents, .. } = run.input()?;
//!             run.call(Charge { reservation: id, cents });
//!         }
//!         On::ToolReply(Charge::NAME, reply) => {
//!             let receipt = reply.read(Charge::TOOL)?;
//!             run.complete(receipt);
//!         }
//!         _ => {}
//!     }
//!     Ok(())
//! }
//!
//! corbits_fn::export!(decide);
//! ```
//!
//! # Failing
//!
//! An `Err` ends the run. A [`Failure`] with a code fails it under that code,
//! so `?` on a tool's reply keeps the tool's own, and `return
//! Err(Failure::new("not-approved", "nobody said yes"))` gives one of yours. One
//! with words alone, as `?` makes of a `&str` and of an input that does not
//! read, fails it as `director-error`, and so does an error of another type.
//!
//! # State and cause
//!
//! A `decide` may be a function of the run's [`State`] and its [`Cause`] too,
//! and answer the [`Command`]s themselves:
//!
//! ```
//! use corbits_fn::director::{Cause, Command, Failure, On, State, ToolName};
//!
//! const COUNT: ToolName<(), u32> = ToolName::new("count");
//!
//! fn decide(_: State, cause: Cause) -> Result<Vec<Command>, Failure> {
//!     Ok(match cause.on() {
//!         On::Started => vec![Command::call_tool("count-1", COUNT, &())?],
//!         On::ToolReply(_, reply) => vec![Command::complete(&reply.read(COUNT)?)?],
//!         _ => vec![],
//!     })
//! }
//!
//! corbits_fn::export!(decide);
//! ```
//!
//! [`State`] reads only what most directors need of the protocol's
//! `RunState`. A director that needs more takes a type of its own in its
//! place, with the fields it reads. Every type here reads from JSON, which is
//! how a test makes one, with no more of an event than the test is about:
//!
//! ```
//! # use corbits_fn::director::{Cause, State};
//! # use serde_json::{from_value, json};
//! let state: State = from_value(json!({ "status": { "trigger": { "payload": 7 } } }))?;
//! let cause: Cause = from_value(json!({ "type": "started" }))?;
//! assert_eq!(state.input::<u32>(), Ok(7));
//! # let _ = cause;
//! # Ok::<(), serde_json::Error>(())
//! ```

use std::fmt;
use std::marker::PhantomData;

use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Number, Value};

mod draft;
pub use draft::{Draft, On};

/// What a decision is made on.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "Received")]
#[non_exhaustive]
#[allow(clippy::large_enum_variant, reason = "a call holds one cause")]
pub enum Cause {
    /// The run began. Its input is [`State::input`].
    #[non_exhaustive]
    Started {
        /// When, as the log says it: `YYYY-MM-DDTHH:MM:SS.sssZ`.
        at: String,
    },
    /// The run took an input: a message, a signal, a timer, an answer.
    #[non_exhaustive]
    Input {
        /// The input, as the log holds it.
        event: Event,
    },
    /// A call the director issued was answered.
    #[non_exhaustive]
    Outcome {
        /// The answer, and the call it answers.
        event: Outcome,
    },
}

/// A cause as the host writes it. Read whole and then told apart, which takes
/// a sixth less of a module than serde's own reading of a tagged enum.
#[derive(Deserialize)]
struct Received {
    #[serde(rename = "type")]
    kind: CauseType,
    #[serde(default)]
    at: String,
    event: Option<Event>,
    #[serde(default)]
    intent: Event,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum CauseType {
    Started,
    Input,
    Outcome,
}

impl TryFrom<Received> for Cause {
    type Error = serde_json::Error;

    fn try_from(received: Received) -> serde_json::Result<Self> {
        let event = || received.event.ok_or_else(|| Error::missing_field("event"));
        Ok(match received.kind {
            CauseType::Started => Self::Started { at: received.at },
            CauseType::Input => Self::Input { event: event()? },
            CauseType::Outcome => {
                let Event { at, kind, data, .. } = event()?;
                let data = OutcomeData::deserialize(data)?;
                Self::Outcome {
                    event: Outcome {
                        at,
                        kind,
                        data,
                        intent: received.intent,
                    },
                }
            }
        })
    }
}

/// An event of the run's log. The host gives every field; one a test leaves
/// out is empty.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
#[non_exhaustive]
pub struct Event {
    /// The event's id.
    pub id: String,
    /// When it was appended: `YYYY-MM-DDTHH:MM:SS.sssZ`.
    pub at: String,
    /// What it is, such as `input.signal` or `intent.tools.run`.
    pub kind: String,
    /// What it says, in the shape its kind has.
    pub data: Value,
}

/// The outcome of a call the director issued, with that call.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct Outcome {
    /// When it was appended: `YYYY-MM-DDTHH:MM:SS.sssZ`.
    pub at: String,
    /// `outcome.` and the op, such as `outcome.tools.run`.
    pub kind: String,
    /// Which call it answers, and the answer.
    pub data: OutcomeData,
    /// The call it answers, as the log holds it.
    pub intent: Event,
}

/// Which call an outcome answers, and the answer.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct OutcomeData {
    /// The id of the call answered.
    pub intent_id: String,
    /// What the port answered.
    pub result: PortResult,
}

/// What a port answered: [`Outcome::result`] reads it as a `Result`.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[non_exhaustive]
pub struct PortResult {
    /// Whether the call succeeded.
    pub ok: bool,
    /// What it answered, when it did.
    #[serde(default)]
    pub output: Value,
    /// Why it did not, when it failed.
    pub error: Option<Failure>,
}

impl Outcome {
    /// What the port answered.
    ///
    /// # Errors
    ///
    /// The port's failure, when the call failed.
    pub fn result(&self) -> Result<&Value, Failure> {
        let PortResult { ok, output, error } = &self.data.result;
        if *ok {
            return Ok(output);
        }
        Err(error
            .clone()
            .unwrap_or_else(|| "the port failed and said nothing".into()))
    }

    /// The tool's call that is answered: its `id`, `name` and `arguments`.
    /// `null` when a test left the call out, or no tool was called.
    #[must_use]
    pub fn call(&self) -> &Value {
        &self.intent.data["input"]["call"]
    }

    /// What `tool` gave (`outcome.tools.run`).
    ///
    /// # Errors
    ///
    /// The failure of the call; what the tool says went wrong, coded
    /// `tool-error` unless it gave a code; `pending` when it waits for an
    /// answer from outside the run; or `unexpected-output` when another tool
    /// was called, or it gave no `O`. `?` in a `decide` fails the run with it.
    pub fn read<A, O: DeserializeOwned>(&self, tool: ToolName<A, O>) -> Result<O, Failure> {
        if let Value::String(called) = &self.call()["name"] {
            if called != tool.name {
                let message = format!("{called} was called, not {tool}");
                return Err(Failure::new("unexpected-output", message));
            }
        }
        let result = &self.result()?["result"];
        let content = &result["content"];
        if !result["pending"].is_null() {
            let message = format!("{tool} waits for an answer from outside the run");
            return Err(Failure::new("pending", message));
        }
        if result["isError"] == true {
            let error = &result["error"];
            return Err(match (&error["code"], &error["message"]) {
                (Value::String(code), Value::String(message)) => Failure::new(code, message),
                _ => Failure::new("tool-error", words(content)),
            });
        }
        let read = if self.kind == "outcome.tools.run" {
            content_as(content).map_err(|why| why.to_string())
        } else {
            Err(format!("{} is not a tool's answer", self.kind))
        };
        read.map_err(|why| {
            Failure::new("unexpected-output", format!("the result of {tool}: {why}"))
        })
    }
}

/// A tool that answers no object is told to the model as text, so text that
/// is not a `T` itself is read as the JSON it says.
fn content_as<T: DeserializeOwned>(content: &Value) -> serde_json::Result<T> {
    let read = T::deserialize(content);
    match (&read, content) {
        (Err(_), Value::String(text)) => match serde_json::from_slice::<Value>(text.as_bytes()) {
            Ok(value) => T::deserialize(&value),
            Err(_) => read,
        },
        _ => read,
    }
}

/// What a person reads in a tool's content: text as it is, that of blocks a
/// line each, an object as its JSON.
fn words(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => {
            let texts = blocks.iter().filter_map(|block| block["text"].as_str());
            texts.collect::<Vec<_>>().join("\n").trim().into()
        }
        content => content.to_string(),
    }
}

/// A tool by name, with its arguments and what it answers: declared once, so
/// that a call or a reading of another type does not compile.
///
/// ```
/// use corbits_fn::director::ToolName;
/// # struct Charge; struct Payment;
/// const CHARGE: ToolName<Charge, Payment> = ToolName::new("charge");
/// ```
///
/// ```compile_fail,E0308
/// use corbits_fn::director::{Command, ToolName};
/// const CHARGE: ToolName<String> = ToolName::new("charge");
/// let call = Command::call_tool("c", CHARGE, &7);
/// ```
///
/// With no `O` named the tool answers `()`, which only `null` reads as, and a
/// tool in TypeScript answers text or an object. For one whose answer does
/// not matter, name [`serde::de::IgnoredAny`], which reads any:
///
/// ```
/// use corbits_fn::director::ToolName;
/// use serde::de::IgnoredAny;
/// # struct Reservation;
/// const RELEASE: ToolName<Reservation, IgnoredAny> = ToolName::new("release");
/// ```
pub struct ToolName<A, O = ()> {
    name: &'static str,
    of: PhantomData<fn(&A) -> O>,
}

impl<A, O> ToolName<A, O> {
    /// The name, for the types annotated.
    #[must_use]
    pub const fn new(name: &'static str) -> Self {
        let of = PhantomData;
        Self { name, of }
    }

    /// The name alone.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        self.name
    }
}

// By hand: a derive would ask the same of the types.
impl<A, O> Clone for ToolName<A, O> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<A, O> Copy for ToolName<A, O> {}

impl<A, O> fmt::Debug for ToolName<A, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ToolName({})", self.name)
    }
}

impl<A, O> fmt::Display for ToolName<A, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(self.name)
    }
}

impl<A, O> From<&'static str> for ToolName<A, O> {
    fn from(name: &'static str) -> Self {
        Self::new(name)
    }
}

impl<A, O> AsRef<str> for ToolName<A, O> {
    fn as_ref(&self) -> &str {
        self.name
    }
}

/// The arguments of one tool: a type that says which. A value of it is the
/// whole call, `run.call(Reserve { item })`, and a pattern may hold its name,
/// where one that is mistyped does not compile.
///
/// ```
/// use corbits_fn::director::{Arguments, On};
/// # #[derive(serde::Deserialize)] struct Reservation;
///
/// #[derive(serde::Serialize)]
/// struct Reserve {
///     item: String,
/// }
///
/// impl Arguments for Reserve {
///     type Output = Reservation;
///     const NAME: &'static str = "reserve";
/// }
///
/// # fn told(on: On) {
/// match on {
///     On::ToolReply(Reserve::NAME, reply) => drop(reply.read(Reserve::TOOL)),
///     _ => {}
/// }
/// # }
/// ```
#[diagnostic::on_unimplemented(
    message = "`{Self}` is not the arguments of a tool",
    note = "`impl Arguments` for it, or name the tool: `run.call_tool(TOOL, &arguments)`"
)]
pub trait Arguments: Serialize + Sized {
    /// What the tool answers.
    type Output;

    /// The tool's name.
    const NAME: &'static str;

    /// The tool's name, with its types.
    const TOOL: ToolName<Self, Self::Output> = ToolName::new(Self::NAME);
}

/// The run as the director sees it: here, what it was started with.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[non_exhaustive]
pub struct State {
    /// How many events its log held when it was read.
    #[serde(default)]
    pub head: u64,
    /// How the run stands.
    pub status: Status,
}

/// How a run stands.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[non_exhaustive]
pub struct Status {
    /// What started it.
    pub trigger: Option<Trigger>,
}

/// What started a run.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[non_exhaustive]
pub struct Trigger {
    /// Who or what: `parent` for a child that another run started.
    #[serde(rename = "type", default)]
    pub kind: String,
    /// The run's input.
    #[serde(default)]
    pub payload: Value,
}

impl State {
    /// What the run was started with, read as a `T`: the payload of its
    /// trigger, or what its parent handed it, alike.
    ///
    /// # Errors
    ///
    /// Why the input is not a `T`.
    pub fn input<T: DeserializeOwned>(&self) -> Result<T, Failure> {
        const OF: &str = "the run's input";
        let Some(Trigger { kind, payload }) = &self.status.trigger else {
            return read(&Value::Null, OF);
        };
        match payload["input"]["ref"].as_str() {
            Some(held) if kind == "parent" => read_held(held, OF),
            _ => read(payload, OF),
        }
    }
}

/// The value a ref holds inline, as a `T`.
fn read_held<T: DeserializeOwned>(reference: &str, what: &str) -> Result<T, Failure> {
    let value: Value = match reference.split_once(':') {
        Some(("text", text)) => text.into(),
        Some(("json", json)) => {
            let mut value =
                serde_json::from_slice(json.as_bytes()).map_err(|why| said(what, &why))?;
            as_the_host_reads(&mut value);
            value
        }
        _ => return Err(said(what, &"not a text: or json: ref")),
    };
    read(&value, what)
}

/// To the host `5.0` is `5`, and only so is it an integer to serde. All that
/// comes another way the host has written.
fn as_the_host_reads(value: &mut Value) {
    match value {
        Value::Number(n) => {
            let whole = n.to_string().strip_suffix(".0").map(str::parse::<i64>);
            if let Some(Ok(whole)) = whole {
                *n = whole.into();
            }
        }
        Value::Array(items) => items.iter_mut().for_each(as_the_host_reads),
        Value::Object(fields) => fields.values_mut().for_each(as_the_host_reads),
        _ => {}
    }
}

fn read<T: DeserializeOwned>(value: &Value, what: &str) -> Result<T, Failure> {
    T::deserialize(value).map_err(|why| said(what, &why))
}

/// `value` as JSON, refused when the host would read another number in it.
fn write(value: &impl Serialize, what: &str) -> Result<Value, Failure> {
    let value = serde_json::to_value(value).map_err(|why| said(what, &why))?;
    match rounded(&value) {
        None => Ok(value),
        Some(n) => {
            let why = format!("{n} is past 2^53, where the host's numbers round: send it as text");
            Err(said(what, &why))
        }
    }
}

/// The first integer in `value` past the last before which a double holds
/// every one.
fn rounded(value: &Value) -> Option<&Number> {
    const MOST: u64 = 1 << 53;
    match value {
        Value::Number(n) => {
            let past = n.as_u64().is_some_and(|n| n > MOST)
                || n.as_i64().is_some_and(|n| n.unsigned_abs() > MOST);
            past.then_some(n)
        }
        Value::Array(items) => items.iter().find_map(rounded),
        Value::Object(fields) => fields.values().find_map(rounded),
        _ => None,
    }
}

/// Why a value does not go in or out: no failure of the run's own, so it has
/// no code.
fn said(what: &str, why: &dyn fmt::Display) -> Failure {
    format!("{what}: {why}").into()
}

/// Why something failed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Failure {
    /// In words.
    pub message: String,
    /// A stable name for the kind of failure, for code to branch on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// The transition rule a refused event broke.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Whether the same call may succeed later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    /// How many milliseconds to wait before it, at most a day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<f64>,
}

impl Failure {
    /// A failure with a code a reader can branch on.
    #[must_use]
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        let message: String = message.into();
        Self {
            code: Some(code.into()),
            ..message.into()
        }
    }

    /// The code, or `None` when whoever failed gave none.
    #[must_use]
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(code) = &self.code {
            write!(f, "{code}: ")?;
        }
        f.write_str(&self.message)
    }
}

impl std::error::Error for Failure {}

/// Words alone, under no code.
impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self {
            message,
            code: None,
            rule: None,
            retryable: None,
            retry_after_ms: None,
        }
    }
}

/// Words alone, under no code.
impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

/// The codes only a node ends a run with. A child ends with one when its node
/// gave up on it.
const UNSERVED: [&str; 2] = ["schedule-to-start-exceeded", "unserved-after-start"];

/// The commands of a `decide`, whose `Err` under a code is the decision to
/// fail with it. One under none is thrown.
///
/// A child's own failure may have a code no executor may write, which would
/// lose what the child said, so its parent fails as `child-failed`.
pub(crate) fn decided(answer: Result<Vec<Command>, Failure>) -> Result<Vec<Command>, Failure> {
    answer.or_else(|mut why| match &why.code {
        None => Err(why),
        Some(code) => {
            if UNSERVED.contains(&code.as_str()) {
                why.code = Some("child-failed".into());
            }
            Ok(vec![Command::Fail { error: why }])
        }
    })
}

/// What a decision answers with. An empty list waits for the next cause.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
#[non_exhaustive]
pub enum Command {
    /// Record a decision in the run's log.
    #[non_exhaustive]
    Append {
        /// The decision.
        event: Decision,
    },
    /// Call a port. Its outcome is a later cause.
    Issue(Issue),
    /// Record a decision of a module, or call one of its ops.
    Module(ModuleCommand),
    /// End the run.
    #[non_exhaustive]
    Complete {
        /// What it answers, if anything.
        #[serde(skip_serializing_if = "Option::is_none")]
        output: Option<Ref>,
    },
    /// End the run as failed.
    #[non_exhaustive]
    Fail {
        /// Why.
        error: Failure,
    },
}

/// A decision a director records, such as `timer.set`: the executor fills
/// the rest of the event.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[non_exhaustive]
pub struct Decision {
    /// What it is.
    pub kind: String,
    /// What it says, in the shape its kind has.
    pub data: Value,
}

/// A value as the log holds it (`json:` and its JSON).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct Ref {
    /// The reference.
    #[serde(rename = "ref")]
    pub reference: String,
}

/// A call of a port.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Issue {
    /// The port, such as `tools`.
    pub port: String,
    /// Its op, such as `run`.
    pub op: String,
    /// What the op is asked.
    pub input: Value,
    /// The call's id in the log. The executor makes one when there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intent_id: Option<String>,
}

impl Issue {
    /// A call of `port`'s `op`.
    ///
    /// # Errors
    ///
    /// Why the input is not JSON, or holds an integer past 2^53.
    pub fn new(
        port: impl Into<String>,
        op: impl Into<String>,
        input: &impl Serialize,
    ) -> Result<Self, Failure> {
        let (port, op) = (port.into(), op.into());
        let input = write(input, &format!("the input of {port}.{op}"))?;
        Ok(Self {
            port,
            op,
            input,
            intent_id: None,
        })
    }

    /// This call under an id of the director's own, unused in the run.
    #[must_use]
    pub fn with_intent_id(mut self, id: impl Into<String>) -> Self {
        self.intent_id = Some(id.into());
        self
    }
}

impl From<Issue> for Command {
    fn from(issue: Issue) -> Self {
        Self::Issue(issue)
    }
}

/// A module's decision (`<module>:<event>`) or a call of its op
/// (`intent.<module>:<op>`).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ModuleCommand {
    /// What it is.
    pub kind: String,
    /// The module's payload.
    pub data: Value,
    /// A call's id in the log. The executor makes one when there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intent_id: Option<String>,
    /// The key a call is made under, for a module whose op takes one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

impl ModuleCommand {
    /// A module's decision or call.
    ///
    /// # Errors
    ///
    /// Why the payload is not JSON, or holds an integer past 2^53.
    pub fn new(kind: impl Into<String>, data: &impl Serialize) -> Result<Self, Failure> {
        let kind = kind.into();
        let data = write(data, &format!("the data of {kind}"))?;
        Ok(Self {
            kind,
            data,
            intent_id: None,
            key: None,
        })
    }

    /// This call under an id of the director's own, unused in the run.
    #[must_use]
    pub fn with_intent_id(mut self, id: impl Into<String>) -> Self {
        self.intent_id = Some(id.into());
        self
    }

    /// This call under a key.
    #[must_use]
    pub fn with_key(mut self, key: impl Into<String>) -> Self {
        self.key = Some(key.into());
        self
    }
}

impl From<ModuleCommand> for Command {
    fn from(command: ModuleCommand) -> Self {
        Self::Module(command)
    }
}

impl Command {
    /// Record a decision.
    ///
    /// # Errors
    ///
    /// Why the data is not JSON, or holds an integer past 2^53.
    pub fn append(kind: impl Into<String>, data: &impl Serialize) -> Result<Self, Failure> {
        let kind = kind.into();
        let data = write(data, &format!("the data of {kind}"))?;
        Ok(Self::Append {
            event: Decision { kind, data },
        })
    }

    /// Call `tool` with these arguments, under an id of the director's own,
    /// unused in the run. Its answer is a later [`Cause::Outcome`], which
    /// [`Outcome::read`] reads.
    ///
    /// # Errors
    ///
    /// Why the arguments are neither a JSON object, which every tool takes,
    /// nor `()`, for a tool that takes none; or that they hold an integer
    /// past 2^53.
    pub fn call_tool<A: Serialize, O>(
        call_id: &str,
        tool: ToolName<A, O>,
        arguments: &A,
    ) -> Result<Self, Failure> {
        let of = format!("the arguments of {tool}");
        let arguments = match write(arguments, &of)? {
            Value::Null => Value::Object(Map::new()),
            arguments @ Value::Object(_) => arguments,
            _ => return Err(said(&of, &"must be a JSON object, as a struct is")),
        };
        // `json!` would copy each value it is given.
        let mut call = json!({ "id": call_id, "name": tool.name });
        call["arguments"] = arguments;
        let mut input = json!({ "grants": [] });
        input["call"] = call;
        Ok(Self::Issue(Issue {
            port: "tools".into(),
            op: "run".into(),
            input,
            intent_id: None,
        }))
    }

    /// End the run with this output.
    ///
    /// # Errors
    ///
    /// Why the output is not JSON, or holds an integer past 2^53.
    pub fn complete(output: &impl Serialize) -> Result<Self, Failure> {
        const OF: &str = "the run's output";
        write(output, OF)?;
        // Of the value itself, so a struct keeps the order of its fields.
        let text = serde_json::to_string(output).map_err(|why| said(OF, &why))?;
        Ok(Self::Complete {
            output: Some(Ref {
                reference: format!("json:{text}"),
            }),
        })
    }

    /// End the run with no output.
    #[must_use]
    pub fn complete_empty() -> Self {
        Self::Complete { output: None }
    }

    /// End the run as failed.
    #[must_use]
    pub fn fail(error: impl Into<Failure>) -> Self {
        Self::Fail {
            error: error.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde::de::IgnoredAny;

    use super::*;

    const LOOK: ToolName<Value, u32> = ToolName::new("look");

    fn json_of(command: impl Into<Command>) -> Value {
        serde_json::to_value(command.into()).unwrap()
    }

    /// Not JSON: an object's keys are strings.
    fn unwritable() -> BTreeMap<(u8, u8), u8> {
        BTreeMap::from([((1, 2), 3)])
    }

    fn outcome(result: &Value) -> Outcome {
        let cause: Cause = serde_json::from_value(json!({
            "type": "outcome",
            "event": {
                "v": 1, "seq": 4, "id": "e4", "at": "2026-01-01T00:00:00.000Z",
                "kind": "outcome.tools.run",
                "data": { "intentId": "i1", "result": result },
            },
            "intent": {
                "id": "e3", "at": "2026-01-01T00:00:00.000Z",
                "kind": "intent.tools.run", "data": { "intentId": "i1" },
            },
        }))
        .unwrap();
        match cause {
            Cause::Outcome { event } => {
                assert_eq!(event.intent.data["intentId"], *event.data.intent_id);
                event
            }
            other => panic!("{other:?}"),
        }
    }

    /// The outcome of a tool that answered `result`.
    fn answered(result: &Value) -> Outcome {
        outcome(&json!({ "ok": true, "output": { "result": result } }))
    }

    #[test]
    fn writes_each_command_as_the_protocol_has_it() {
        assert_eq!(
            json_of(Command::append("timer.cleared", &json!({ "timerId": "t" })).unwrap()),
            json!({ "type": "append", "event": { "kind": "timer.cleared", "data": { "timerId": "t" } } })
        );
        assert_eq!(
            json_of(Command::call_tool("c", LOOK, &json!({ "at": 1 })).unwrap()),
            json!({
                "type": "issue", "port": "tools", "op": "run",
                "input": { "call": { "id": "c", "name": "look", "arguments": { "at": 1 } }, "grants": [] },
            })
        );
        assert_eq!(
            json_of(Issue::new("p", "o", &1).unwrap().with_intent_id("i")),
            json!({ "type": "issue", "port": "p", "op": "o", "input": 1, "intentId": "i" })
        );
        assert_eq!(
            json_of(
                ModuleCommand::new("intent.pay:charge", &1)
                    .unwrap()
                    .with_key("k")
            ),
            json!({ "type": "module", "kind": "intent.pay:charge", "data": 1, "key": "k" })
        );
        assert_eq!(
            json_of(Command::complete(&json!({ "a": 1 })).unwrap()),
            json!({ "type": "complete", "output": { "ref": "json:{\"a\":1}" } })
        );
        assert_eq!(
            json_of(Command::complete_empty()),
            json!({ "type": "complete" })
        );
        assert_eq!(
            json_of(Command::fail(Failure::new("mine", "no"))),
            json!({ "type": "fail", "error": { "message": "no", "code": "mine" } })
        );
        assert_eq!(
            json_of(Command::fail("no")),
            json!({ "type": "fail", "error": { "message": "no" } })
        );
    }

    #[test]
    fn says_so_when_a_value_is_not_json() {
        let why = Command::complete(&unwritable()).unwrap_err();
        assert_eq!(why.to_string(), "the run's output: key must be a string");
        let why = Command::call_tool("c", ToolName::<_>::new("look"), &unwritable()).unwrap_err();
        assert_eq!(
            why.to_string(),
            "the arguments of look: key must be a string"
        );
    }

    #[test]
    fn refuses_an_integer_the_host_would_round() {
        const MOST: u64 = 1 << 53;
        let ask = |n: u64| Command::call_tool("c", LOOK, &json!({ "of": [{ "order": n }] }));
        assert!(ask(MOST).is_ok());
        assert_eq!(
            ask(MOST + 1).unwrap_err().to_string(),
            "the arguments of look: 9007199254740993 is past 2^53, where the host's numbers round: send it as text"
        );
        assert!(Command::append("k", &-9_007_199_254_740_993_i64).is_err());
        assert!(Command::complete(&[1.5e300]).is_ok());
        let why = Command::complete(&[u64::MAX]).unwrap_err();
        assert!(why
            .to_string()
            .starts_with("the run's output: 18446744073709551615 is past"));
    }

    #[test]
    fn refuses_arguments_that_are_no_object() {
        let why = Command::call_tool("c", LOOK, &json!([1])).unwrap_err();
        assert_eq!(
            why.to_string(),
            "the arguments of look: must be a JSON object, as a struct is"
        );
    }

    #[test]
    fn reads_what_a_tool_gave() {
        let stock = answered(&json!({ "callId": "c", "content": { "units": 3 } }));
        let units: BTreeMap<String, u32> = stock.read(ToolName::<(), _>::new("stock")).unwrap();
        assert_eq!(units["units"], 3);
        let words = answered(&json!({ "content": "3" }));
        assert_eq!(
            words.read(ToolName::<(), String>::new("look")).unwrap(),
            "3"
        );
    }

    #[test]
    fn any_answer_is_read_by_a_tool_whose_answer_does_not_matter() {
        const RELEASE: ToolName<(), IgnoredAny> = ToolName::new("release");
        for content in [json!("done"), json!({ "id": 1 }), json!([])] {
            assert!(answered(&json!({ "content": content }))
                .read(RELEASE)
                .is_ok());
        }
        let failed = answered(&json!({ "content": "no", "isError": true }));
        assert_eq!(failed.read(RELEASE).unwrap_err().code(), Some("tool-error"));
    }

    #[test]
    fn reads_text_as_the_json_it_says() {
        assert_eq!(answered(&json!({ "content": "3" })).read(LOOK), Ok(3));
        let nothing = answered(&json!({ "content": "null" }));
        assert_eq!(nothing.read(ToolName::<()>::new("look")), Ok(()));
    }

    #[test]
    fn a_result_of_another_type_is_unexpected() {
        let why = answered(&json!({ "content": "words" }))
            .read(LOOK)
            .unwrap_err();
        assert_eq!(why.code(), Some("unexpected-output"));
        assert_eq!(
            why.message,
            "the result of look: invalid type: string \"words\", expected u32"
        );
    }

    #[test]
    fn an_outcome_of_no_tool_is_unexpected() {
        let mut event = outcome(&json!({ "ok": true, "output": {} }));
        event.kind = "outcome.inference.complete".into();
        // `()` reads from the `null` that is there.
        let why = event.read(ToolName::<()>::new("look")).unwrap_err();
        assert_eq!(why.code(), Some("unexpected-output"));
        assert_eq!(
            why.message,
            "the result of look: outcome.inference.complete is not a tool's answer"
        );
    }

    #[test]
    fn a_tool_that_failed_gives_its_own_failure() {
        let failed = |result| answered(&result).read(LOOK).unwrap_err();
        assert_eq!(
            failed(json!({
                "content": "no", "isError": true, "error": { "code": "closed", "message": "shut" },
            })),
            Failure::new("closed", "shut")
        );
        assert_eq!(
            failed(json!({ "content": "no", "isError": true })),
            Failure::new("tool-error", "no")
        );
        let blocks = json!([
            { "type": "text", "text": "a" },
            { "type": "image", "data": "" },
            { "type": "text", "text": "b" },
        ]);
        assert_eq!(
            failed(json!({ "content": blocks, "isError": true })),
            Failure::new("tool-error", "a\nb")
        );
        assert_eq!(
            failed(json!({ "content": { "left": 0 }, "isError": true })),
            Failure::new("tool-error", "{\"left\":0}")
        );
        assert_eq!(
            failed(json!({ "content": "3", "pending": { "request": {} } })),
            Failure::new("pending", "look waits for an answer from outside the run")
        );
    }

    #[test]
    fn a_call_that_failed_gives_the_ports_failure() {
        let error = json!({ "message": "slow", "retryable": true, "retryAfterMs": 1.5 });
        let failed = outcome(&json!({ "ok": false, "error": error }));
        let failure = failed.read(LOOK).unwrap_err();
        assert_eq!(serde_json::to_value(failure).unwrap(), error);
    }

    #[test]
    fn a_failure_says_its_code() {
        assert_eq!(Failure::new("closed", "shut").to_string(), "closed: shut");
        assert_eq!(Failure::from("shut").to_string(), "shut");
    }

    fn started_by(trigger: &Value) -> State {
        serde_json::from_value(json!({ "head": 1, "status": { "trigger": trigger } })).unwrap()
    }

    #[test]
    fn reads_the_runs_input() {
        let state = started_by(&json!({ "type": "api", "payload": 7 }));
        assert_eq!(state.input(), Ok(7));
        let why = state.input::<String>().unwrap_err();
        assert!(why.to_string().starts_with("the run's input: "));
        assert_eq!(started_by(&Value::Null).input(), Ok(()));
    }

    #[test]
    fn reads_what_a_parent_handed_its_child() {
        let handed = |held: &str| {
            let payload = json!({ "parentRunId": "p", "input": { "ref": held } });
            started_by(&json!({ "type": "parent", "payload": payload }))
        };
        assert_eq!(handed("json:[7]").input(), Ok([7]));
        assert_eq!(handed("text:json:").input(), Ok("json:".to_owned()));
        // As the host reads a number: a parent in Rust may write 5.0 for 5.
        assert_eq!(
            handed("json:{\"n\":[5.0,-2e3]}").input(),
            Ok(json!({ "n": [5, -2000] }))
        );
        assert_eq!(handed("json:5.0").input(), Ok(5));
        assert_eq!(handed("json:5.5").input(), Ok(5.5));
        assert_eq!(handed("json:1e300").input(), Ok(1e300));
        let why = handed("blob:x").input::<String>().unwrap_err();
        assert_eq!(why.to_string(), "the run's input: not a text: or json: ref");
        // Any other caller's payload is its own, whatever is in it.
        let api = json!({ "type": "api", "payload": { "input": { "ref": "json:7" } } });
        assert!(started_by(&api).input::<u32>().is_err());
    }

    #[test]
    fn refuses_what_is_no_cause() {
        let refused = |cause| {
            serde_json::from_value::<Cause>(cause)
                .unwrap_err()
                .to_string()
        };
        assert_eq!(refused(json!({ "type": "input" })), "missing field `event`");
        assert!(refused(json!({ "type": "woken" })).starts_with("unknown variant `woken`"));
        let event = json!({ "kind": "outcome.tools.run", "data": {} });
        assert_eq!(
            refused(json!({ "type": "outcome", "event": event })),
            "missing field `intentId`"
        );
        let input = json!({ "type": "input", "event": { "kind": "input.signal", "data": 1 } });
        let Ok(Cause::Input { event }) = serde_json::from_value(input) else {
            panic!("an input")
        };
        assert_eq!((&*event.kind, event.data), ("input.signal", json!(1)));
    }

    #[test]
    fn an_event_may_leave_out_what_a_test_is_not_about() {
        let cause: Cause = serde_json::from_value(json!({
            "type": "outcome",
            "event": {
                "kind": "outcome.tools.run",
                "data": { "intentId": "i", "result": { "ok": true } },
            },
        }))
        .unwrap();
        assert!(matches!(cause, Cause::Outcome { event } if event.intent == Event::default()));
        assert!(serde_json::from_value::<Cause>(json!({ "type": "started" })).is_ok());
    }

    #[test]
    fn another_tools_answer_is_refused() {
        let mut reply = answered(&json!({ "content": "3" }));
        assert_eq!(reply.read(LOOK), Ok(3));
        reply.intent.data = json!({ "input": { "call": { "id": "c", "name": "look" } } });
        assert_eq!(reply.read(LOOK), Ok(3));
        let why = reply.read(ToolName::<(), u32>::new("find")).unwrap_err();
        assert_eq!(why.code(), Some("unexpected-output"));
        assert_eq!(why.message, "look was called, not find");
    }

    #[test]
    fn a_tool_of_no_arguments_is_called_with_nothing() {
        let call = json_of(Command::call_tool("c", ToolName::<()>::new("now"), &()).unwrap());
        assert_eq!(call["input"]["call"]["arguments"], json!({}));
    }
}
