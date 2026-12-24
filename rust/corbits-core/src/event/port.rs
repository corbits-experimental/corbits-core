//! The driven ports' ops (§4.4): what an intent records as issued and what
//! an outcome records as the port's answer.

use std::fmt;
use std::str::FromStr;

use serde::de::DeserializeOwned;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use super::issues::{self, Issues};
use super::shapes::{
    with_required, Failure, GrantRef, InferenceOptions, InferenceSourceRef, Object,
    OutboundMessage, SendReceipt, SendStatus, SidecarSpec, StopReason, TokenUsage, ToolCall,
    ToolDefinition, ToolResult, Turn,
};
use super::text::{Id, MessageId, NonEmpty};
use crate::values::{read_text, UNEXPECTED};

/// Declares the driven ops (§4.4, `PORT_OPS`): an `Op` per row, with what a
/// director issues for it (`Issued`), what its outcome records of an ok
/// answer (`Recorded`), and whether recovery may call it again. The row's
/// comment is the `Op`'s.
///
/// ```text
/// driven_ops! {
///     "tools.list" => ToolsList { issued: Empty, recorded: ToolsListOutput, idempotent: true },
/// }
/// ```
///
/// expands to `enum Op { ToolsList }` with `Op::ALL`, `name()`
/// (`"tools.list"`), `parse` and `idempotent()`, and to
/// `enum Issued { ToolsList(Empty) }` and
/// `enum Recorded { ToolsList(ToolsListOutput) }`, each with `op()`,
/// `from_json(op, value)` and `to_json()`.
macro_rules! driven_ops {
    ($($(#[$doc:meta])* $name:literal => $op:ident {
        issued: $issued:ty,
        recorded: $recorded:ty,
        idempotent: $idempotent:literal $(,)?
    },)+) => {
        /// Every driven op, `<port>.<op>`.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        #[non_exhaustive]
        pub enum Op {
            $($(#[$doc])* $op,)+
        }

        impl Op {
            /// Every op, in the table's order.
            pub const ALL: &'static [Op] = &[$(Op::$op),+];

            /// The op as the log spells it, `tools.run`.
            pub fn name(self) -> &'static str {
                match self {
                    $(Op::$op => $name,)+
                }
            }

            /// The kind of an intent of the op, `intent.tools.run`.
            pub(super) fn intent(self) -> &'static str {
                match self {
                    $(Op::$op => concat!("intent.", $name),)+
                }
            }

            /// The kind of an outcome of the op, `outcome.tools.run`.
            pub(super) fn outcome(self) -> &'static str {
                match self {
                    $(Op::$op => concat!("outcome.", $name),)+
                }
            }

            /// The op of this name, or `None` when there is none.
            pub fn parse(name: &str) -> Option<Op> {
                match name {
                    $($name => Some(Op::$op),)+
                    _ => None,
                }
            }

            /// Whether recovery may call the op again.
            pub fn idempotent(self) -> bool {
                match self {
                    $(Op::$op => $idempotent,)+
                }
            }
        }

        per_op! {
            /// What a director issues and an intent records, one variant per op.
            Issued { $($name $op($issued),)+ }
        }

        per_op! {
            /// What an outcome records of an ok answer, one variant per op.
            Recorded { $($name $op($recorded),)+ }
        }
    };
}

/// An enum with a value per op, read and written as that op's JSON: the
/// `Issued` and `Recorded` halves of `driven_ops!`.
macro_rules! per_op {
    ($(#[$doc:meta])* $name:ident { $($spelled:literal $op:ident($ty:ty),)+ }) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq)]
        #[non_exhaustive]
        pub enum $name {
            $(
                #[doc = concat!("Of `", $spelled, "`.")]
                $op($ty),
            )+
        }

        impl $name {
            /// The op the value is of.
            pub fn op(&self) -> Op {
                match self {
                    $($name::$op(_) => Op::$op,)+
                }
            }

            /// Reads the value of `op` from JSON, as leniently as the module
            /// [`shapes`](crate::event::shapes) says a shape alone is read.
            ///
            /// # Errors
            ///
            /// For a value not of the op's shape, naming each key it does not
            /// take.
            pub fn from_json(op: Op, value: &Value) -> Result<Self, Issues> {
                match op {
                    $(Op::$op => issues::read(value).map($name::$op),)+
                }
            }

            /// The value as the log holds it, without its op.
            pub fn to_json(&self) -> Value {
                let value = match self {
                    $($name::$op(value) => serde_json::to_value(value),)+
                };
                value.expect("a protocol shape is always JSON")
            }
        }
    };
}

driven_ops! {
    /// Asks a model for the next turn of the conversation.
    "inference.complete" => InferenceComplete {
        issued: InferenceIssued, recorded: InferenceOutput, idempotent: false,
    },
    /// Runs one call of a tool.
    "tools.run" => ToolsRun { issued: ToolsRunInput, recorded: ToolOutput, idempotent: false },
    /// Asks which tools the run may call.
    "tools.list" => ToolsList { issued: Empty, recorded: ToolsListOutput, idempotent: true },
    /// Sends a message out of the run.
    "messaging.send" => MessagingSend {
        issued: SendInput, recorded: SendOutput, idempotent: false,
    },
    /// Asks whether an agent may act, before it does.
    "access.decide" => AccessDecide {
        issued: AccessRequest, recorded: AccessOutput, idempotent: true,
    },
    /// Asks which credential a handle stands for, never its material.
    "secrets.resolve" => SecretsResolve {
        issued: ResolveInput, recorded: ResolveOutput, idempotent: true,
    },
    /// Encrypts a credential to one sidecar's key.
    "secrets.seal" => SecretsSeal { issued: SealInput, recorded: EnvelopeHash, idempotent: true },
    /// Starts a sidecar, a process apart that alone opens sealed material.
    "isolation.start" => IsolationStart {
        issued: StartInput, recorded: StartOutput, idempotent: false,
    },
    /// Hands a sidecar a sealed credential.
    "isolation.deliver" => IsolationDeliver {
        issued: DeliverIssued, recorded: EnvelopeHash, idempotent: true,
    },
    /// Runs one call of a tool inside a sidecar.
    "isolation.call" => IsolationCall {
        issued: SidecarCallInput, recorded: ToolOutput, idempotent: false,
    },
    /// Stops a sidecar.
    "isolation.stop" => IsolationStop { issued: StopInput, recorded: Empty, idempotent: true },
}

impl Op {
    /// The port the op belongs to: `tools` of `tools.run`.
    pub fn port(self) -> &'static str {
        self.name().split_once('.').map_or("", |(port, _)| port)
    }
}

impl fmt::Display for Op {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

impl AsRef<str> for Op {
    fn as_ref(&self) -> &str {
        self.name()
    }
}

/// No driven op has this name.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0:?} is no port's op")]
pub struct UnknownOp(String);

impl FromStr for Op {
    type Err = UnknownOp;
    fn from_str(name: &str) -> Result<Self, UnknownOp> {
        Self::parse(name).ok_or_else(|| UnknownOp(name.into()))
    }
}

impl Serialize for Op {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.name())
    }
}

impl<'de> Deserialize<'de> for Op {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        name.parse().map_err(serde::de::Error::custom)
    }
}

with_required! {
    InferenceIssued(source: InferenceSourceRef, tools: Vec<ToolDefinition>) { conversation, turns, options }
    AccessRequest(agent: String, action: String, resource: String) { context }
    InferenceOutput(turn: Turn, usage: TokenUsage, stop_reason: StopReason) { served }
    AccessOutput(decision: AccessDecision) { matched, reason, request }
}

/// `inference.complete` as issued.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct InferenceIssued {
    /// The model source asked.
    pub source: InferenceSourceRef,
    /// How many entries of the run's conversation are sent, from its start. The
    /// executor reads their turns from the log, so the log does not repeat them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<u64>,
    /// Turns sent after those of the conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<Vec<Turn>>,
    /// The tools the model may call, none when empty.
    pub tools: Vec<ToolDefinition>,
    /// The adapter's defaults when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<InferenceOptions>,
}

/// `tools.run`: one call of a tool.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolsRunInput {
    /// The tool and its arguments.
    pub call: ToolCall,
    /// The access rules that allowed the call.
    pub grants: Vec<GrantRef>,
}

/// The input or the output of an op that has none.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

/// `messaging.send`: a message to go out.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendInput {
    /// The message, as the adapter sends it.
    pub message: OutboundMessage,
}

/// `access.decide`: whether `agent` may do `action` to `resource`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct AccessRequest {
    /// Who asks, as an access word: `agent:<id>` or `workflow:<id>`.
    pub agent: String,
    /// What it asks to do, as an access word: `tool:<name>`, or
    /// `director:<ref>` and `director:<ref>@<pool>` to start a child.
    pub action: String,
    /// What it asks to do it to, as an access word: `run:<runId>`.
    pub resource: String,
    /// What else a rule may judge by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Object>,
}

/// `secrets.resolve`: which credential a handle stands for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolveInput {
    /// What the director knows the credential by.
    pub handle: Id,
    /// Who asks for it.
    pub agent: String,
}

/// `secrets.seal`: a credential to be sealed for a sidecar.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SealInput {
    /// The credential, as a resolve named it.
    pub credential_id: String,
    /// The version of it, as the resolve named it.
    pub version: String,
    /// The `public_key` of the sidecar the envelope is for.
    pub recipient_public_key: String,
    /// Who asks for it.
    pub agent: String,
}

/// `isolation.start`: a sidecar to be started.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartInput {
    /// What to start.
    pub spec: SidecarSpec,
}

/// `isolation.deliver` as issued: the envelope is named by its hash, and the
/// executor hands the port the one it kept of the seal.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DeliverIssued {
    /// The sidecar it is for.
    pub sidecar_id: Id,
    /// The hash the seal's outcome recorded.
    pub envelope_hash: String,
    /// What the sidecar's tools read the material by.
    pub name: NonEmpty,
}

/// `isolation.call`: one call of a tool inside a sidecar.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SidecarCallInput {
    /// The sidecar the call runs in.
    pub sidecar_id: Id,
    /// The tool and its arguments.
    pub call: ToolCall,
    /// The access rules that allowed the call.
    pub grants: Vec<GrantRef>,
}

/// `isolation.stop`: a sidecar to be stopped.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StopInput {
    /// The sidecar to stop.
    pub sidecar_id: Id,
}

/// What the model answered.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct InferenceOutput {
    /// The model's reply, an assistant turn.
    pub turn: Turn,
    /// The tokens the reply cost.
    pub usage: TokenUsage,
    /// Why the model stopped where it did.
    pub stop_reason: StopReason,
    /// The source that answered, when it is not the one asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub served: Option<InferenceSourceRef>,
}

impl InferenceOutput {
    /// What the model said, as a `T`: its text as it is, else the JSON that the
    /// text is, in a fence or not.
    ///
    /// ```
    /// # use corbits_core::{DirectorError, Draft, On};
    /// fn decide(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    ///     if let On::ModelReply(reply) = run.on() {
    ///         let cities: Vec<String> = reply?.read()?;
    ///         run.complete(cities);
    ///     }
    ///     Ok(())
    /// }
    /// ```
    ///
    /// # Errors
    ///
    /// `unexpected-output` when it is no `T`, with where the problem is.
    pub fn read<T: DeserializeOwned>(&self) -> Result<T, Failure> {
        read_text("the model's reply", &self.turn.text().into())
            .map_err(|why| Failure::new(UNEXPECTED, why.to_string()))
    }
}

/// What a tool call gave.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolOutput {
    /// What the tool returned. A tool that fails is a result with `is_error`;
    /// a call that never ran is the outcome's Failure.
    pub result: ToolResult,
}

/// The tools the run may call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolsListOutput {
    /// Each tool, as the model is offered it.
    pub tools: Vec<ToolDefinition>,
}

/// What the sending gave.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendOutput {
    /// The message's id, and how far it got.
    pub receipt: SendReceipt,
}

impl SendOutput {
    /// The message waits to be sent, and goes by this id: one the channel gave
    /// it, or, where it gives none, the call's own `context.intent_id`.
    pub fn queued(message_id: impl Into<MessageId>) -> Self {
        Self::of(message_id.into(), SendStatus::Queued)
    }

    /// The message arrived, and goes by this id.
    pub fn delivered(message_id: impl Into<MessageId>) -> Self {
        Self::of(message_id.into(), SendStatus::Delivered)
    }

    fn of(message_id: MessageId, status: SendStatus) -> Self {
        let receipt = SendReceipt { message_id, status };
        Self { receipt }
    }
}

/// Whether an agent may do what it asked. The three answers are all there
/// are, so a `match` on them needs no arm for another.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccessDecision {
    /// It may.
    Allow,
    /// It may not.
    Deny,
    /// A person decides, at an approval gate.
    Ask,
}

/// The decision, and what it rests on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct AccessOutput {
    /// Whether the action may be done.
    pub decision: AccessDecision,
    /// The grants the decision rests on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched: Option<Vec<GrantRef>>,
    /// Why it denies or asks; the model reads a denial's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// What an approver is shown for an `ask`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::shapes::present"
    )]
    pub request: Option<Value>,
}

/// The credential the handle stands for, never its material.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ResolveOutput {
    /// The credential, as the secrets adapter names it.
    pub credential_id: String,
    /// Which version of it is current.
    pub version: String,
}

/// A seal's output as recorded: its envelope never reaches the log.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EnvelopeHash {
    /// The lowercase hex SHA-256 of the envelope.
    pub envelope_hash: String,
}

/// The sidecar started.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StartOutput {
    /// What later calls name the sidecar by.
    pub sidecar_id: Id,
    /// The sidecar's X25519 key, which a credential is sealed to.
    pub public_key: String,
}

/// A port's answer, written `{ ok: true, output }` or `{ ok: false, error }`.
/// It converts from and to a `Result`, whose own JSON is another.
#[derive(Clone, Debug, PartialEq)]
pub enum PortResult<T> {
    /// What the op gave.
    Ok(T),
    /// Why it gave nothing.
    Err(Failure),
}

impl<T> PortResult<T> {
    /// The failure, or `None` for an ok answer.
    pub fn failure(&self) -> Option<&Failure> {
        self.as_ref().err()
    }

    /// The answer by reference, as a `Result`.
    pub fn as_ref(&self) -> Result<&T, &Failure> {
        match self {
            PortResult::Ok(output) => Ok(output),
            PortResult::Err(failure) => Err(failure),
        }
    }

    /// The answer as a `Result`, for `?` and its combinators.
    pub fn into_result(self) -> Result<T, Failure> {
        self.into()
    }

    /// An ok answer changed by `f`, a failure as it is.
    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> PortResult<U> {
        self.into_result().map(f).into()
    }
}

impl<T> From<Result<T, Failure>> for PortResult<T> {
    fn from(result: Result<T, Failure>) -> Self {
        match result {
            Ok(output) => PortResult::Ok(output),
            Err(failure) => PortResult::Err(failure),
        }
    }
}

impl<T> From<PortResult<T>> for Result<T, Failure> {
    fn from(result: PortResult<T>) -> Self {
        match result {
            PortResult::Ok(output) => Ok(output),
            PortResult::Err(failure) => Err(failure),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, bound(deserialize = "T: Deserialize<'de>"))]
struct WireResult<T> {
    ok: bool,
    #[serde(default, deserialize_with = "super::shapes::present")]
    output: Option<T>,
    #[serde(default)]
    error: Option<Failure>,
}

impl<T: Serialize> Serialize for PortResult<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut wire = serializer.serialize_struct("PortResult", 2)?;
        match self {
            PortResult::Ok(output) => {
                wire.serialize_field("ok", &true)?;
                wire.serialize_field("output", output)?;
            }
            PortResult::Err(error) => {
                wire.serialize_field("ok", &false)?;
                wire.serialize_field("error", error)?;
            }
        }
        wire.end()
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for PortResult<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        match WireResult::<T>::deserialize(deserializer)? {
            WireResult {
                ok: true,
                output: Some(output),
                error: None,
            } => Ok(PortResult::Ok(output)),
            WireResult {
                ok: false,
                output: None,
                error: Some(error),
            } => Ok(PortResult::Err(error)),
            WireResult { ok: true, .. } => {
                Err(D::Error::custom("an ok result holds output and no error"))
            }
            WireResult { ok: false, .. } => Err(D::Error::custom(
                "a failed result holds error and no output",
            )),
        }
    }
}
