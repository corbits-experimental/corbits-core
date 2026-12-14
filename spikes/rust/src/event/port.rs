//! The driven ports' ops (§4.4): what an intent records as issued and what
//! an outcome records as the port's answer.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use super::issues::{self, Issues};
use super::shapes::{
    Failure, GrantRef, InferenceOptions, InferenceSourceRef, Object, OutboundMessage, SendReceipt,
    SidecarId, SidecarSpec, StopReason, TokenUsage, ToolCall, ToolDefinition, ToolResult, Turn,
};
use super::text::{Id, NonEmpty};

/// Declares the driven ops (§4.4, `PORT_OPS`): an `Op` per row, with what a
/// director issues for it (`Issued`), what its outcome records of an ok
/// answer (`Recorded`), and whether recovery may call it again.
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
    ($($name:literal => $op:ident {
        issued: $issued:ty,
        recorded: $recorded:ty,
        idempotent: $idempotent:literal $(,)?
    },)+) => {
        /// Every driven op, `<port>.<op>`.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum Op {
            $($op,)+
        }

        impl Op {
            /// Every op, in the table's order.
            pub const ALL: &'static [Op] = &[$(Op::$op),+];

            pub fn name(self) -> &'static str {
                match self {
                    $(Op::$op => $name,)+
                }
            }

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
            Issued { $($op($issued),)+ }
        }

        per_op! {
            /// What an outcome records of an ok answer, one variant per op.
            Recorded { $($op($recorded),)+ }
        }
    };
}

/// An enum with a value per op, read and written as that op's JSON: the
/// `Issued` and `Recorded` halves of `driven_ops!`.
macro_rules! per_op {
    ($(#[$doc:meta])* $name:ident { $($op:ident($ty:ty),)+ }) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq)]
        pub enum $name {
            $($op($ty),)+
        }

        impl $name {
            pub fn op(&self) -> Op {
                match self {
                    $($name::$op(_) => Op::$op,)+
                }
            }

            /// Reads the value of `op` from JSON, naming each key it does not take.
            pub fn from_json(op: Op, value: Value) -> Result<Self, Issues> {
                match op {
                    $(Op::$op => issues::read(value).map($name::$op),)+
                }
            }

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
    "inference.complete" => InferenceComplete {
        issued: InferenceIssued, recorded: InferenceOutput, idempotent: false,
    },
    "tools.run" => ToolsRun { issued: ToolsRunInput, recorded: ToolOutput, idempotent: false },
    "tools.list" => ToolsList { issued: Empty, recorded: ToolsListOutput, idempotent: true },
    "messaging.send" => MessagingSend {
        issued: SendInput, recorded: SendOutput, idempotent: false,
    },
    "access.decide" => AccessDecide {
        issued: AccessRequest, recorded: AccessOutput, idempotent: true,
    },
    "secrets.resolve" => SecretsResolve {
        issued: ResolveInput, recorded: ResolveOutput, idempotent: true,
    },
    "secrets.seal" => SecretsSeal { issued: SealInput, recorded: EnvelopeHash, idempotent: true },
    "isolation.start" => IsolationStart {
        issued: StartInput, recorded: StartOutput, idempotent: false,
    },
    "isolation.deliver" => IsolationDeliver {
        issued: DeliverIssued, recorded: EnvelopeHash, idempotent: true,
    },
    "isolation.call" => IsolationCall {
        issued: SidecarCallInput, recorded: ToolOutput, idempotent: false,
    },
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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InferenceIssued {
    pub source: InferenceSourceRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<Vec<Turn>>,
    pub tools: Vec<ToolDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<InferenceOptions>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolsRunInput {
    pub call: ToolCall,
    pub grants: Vec<GrantRef>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendInput {
    pub message: OutboundMessage,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccessRequest {
    pub agent: String,
    pub action: String,
    pub resource: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Object>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolveInput {
    pub handle: Id,
    pub agent: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SealInput {
    pub credential_id: String,
    pub version: String,
    pub recipient_public_key: String,
    pub agent: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartInput {
    pub spec: SidecarSpec,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DeliverIssued {
    pub sidecar_id: SidecarId,
    pub envelope_hash: String,
    pub name: NonEmpty,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SidecarCallInput {
    pub sidecar_id: SidecarId,
    pub call: ToolCall,
    pub grants: Vec<GrantRef>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StopInput {
    pub sidecar_id: SidecarId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InferenceOutput {
    pub turn: Turn,
    pub usage: TokenUsage,
    pub stop_reason: StopReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub served: Option<InferenceSourceRef>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolOutput {
    pub result: ToolResult,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolsListOutput {
    pub tools: Vec<ToolDefinition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendOutput {
    pub receipt: SendReceipt,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccessDecision {
    Allow,
    Deny,
    Ask,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccessOutput {
    pub decision: AccessDecision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched: Option<Vec<GrantRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::shapes::present"
    )]
    pub request: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ResolveOutput {
    pub credential_id: String,
    pub version: String,
}

/// A seal's output as recorded: its envelope never reaches the log.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EnvelopeHash {
    pub envelope_hash: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StartOutput {
    pub sidecar_id: SidecarId,
    pub public_key: String,
}

/// `{ ok: true, output } | { ok: false, error }`.
#[derive(Clone, Debug, PartialEq)]
pub enum PortResult<T> {
    Ok(T),
    Err(Failure),
}

impl<T> PortResult<T> {
    pub fn failure(&self) -> Option<&Failure> {
        match self {
            PortResult::Ok(_) => None,
            PortResult::Err(failure) => Some(failure),
        }
    }

    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> PortResult<U> {
        match self {
            PortResult::Ok(value) => PortResult::Ok(f(value)),
            PortResult::Err(failure) => PortResult::Err(failure),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, bound(deserialize = "T: Deserialize<'de>"))]
struct WireResult<T> {
    ok: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::shapes::present"
    )]
    output: Option<T>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<Failure>,
}

impl<T: Serialize + Clone> Serialize for PortResult<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let wire = match self {
            PortResult::Ok(output) => WireResult {
                ok: true,
                output: Some(output.clone()),
                error: None,
            },
            PortResult::Err(error) => WireResult {
                ok: false,
                output: None,
                error: Some(error.clone()),
            },
        };
        wire.serialize(serializer)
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
