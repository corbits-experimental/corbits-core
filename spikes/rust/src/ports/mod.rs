//! The ports an executor runs on and the driven
//! ports a director's intents reach (§4.4).

pub mod driven;
pub mod http;
pub mod log;
pub mod memory;
pub mod node;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

pub use log::parse_append;
pub use node::{Abandoned, Holder, NodeInbox, NodeLease, NodeLog, RunsPage, Waiting};

use crate::event::{Event, Id, InputId, IsoTime, Name, NewEvent, NewInput};

/// A port that could not answer: a store unreachable, a wire refusal. Not a
/// domain answer, which every port returns as a value.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct PortError(pub String);

pub type PortCall<T> = Result<T, PortError>;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendRequest {
    pub run_id: Id,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_seq: Option<u64>,
    pub lease: u64,
    pub events: Vec<NewEvent>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppendError {
    LeaseLost,
    SequenceConflict,
    DuplicateEvent,
    ChainBroken,
    RunErased,
    TooLarge,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AppendResult {
    Ok { head: u64, owed: bool },
    Err(AppendError),
}

#[derive(Serialize, Deserialize)]
struct WireAppendResult {
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    head: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<AppendError>,
}

impl Serialize for AppendResult {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let wire = match self {
            AppendResult::Ok { head, owed } => WireAppendResult {
                ok: true,
                head: Some(*head),
                owed: owed.then_some(true),
                error: None,
            },
            AppendResult::Err(error) => WireAppendResult {
                ok: false,
                head: None,
                owed: None,
                error: Some(*error),
            },
        };
        wire.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for AppendResult {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = WireAppendResult::deserialize(deserializer)?;
        match (wire.ok, wire.head, wire.error) {
            (true, Some(head), None) => Ok(AppendResult::Ok {
                head,
                owed: wire.owed == Some(true),
            }),
            (false, None, Some(error)) => Ok(AppendResult::Err(error)),
            _ => Err(serde::de::Error::custom(
                "an append result is { ok: true, head } or { ok: false, error }",
            )),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadRequest {
    pub run_id: Id,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u64>,
}

/// The store of record (§4.1), as much of it as an executor uses.
#[async_trait]
pub trait LogStore: Send + Sync {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult>;
    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>>;
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcquireRequest {
    pub run_id: Id,
    pub executor_id: Name,
    pub ttl_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AcquireResult {
    Acquired {
        ok: True,
        lease: u64,
        #[serde(rename = "expiresAt")]
        expires_at: IsoTime,
    },
    Held {
        ok: False,
        #[serde(rename = "heldBy")]
        held_by: Name,
    },
    Retired {
        ok: False,
        retired: True,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewRequest {
    pub run_id: Id,
    pub lease: u64,
    pub ttl_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RenewResult {
    Renewed {
        ok: True,
        #[serde(rename = "expiresAt")]
        expires_at: IsoTime,
    },
    Lost {
        ok: False,
        error: LeaseLost,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LeaseLost {
    LeaseLost,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseRequest {
    pub run_id: Id,
    pub lease: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unfinished: bool,
    /// The run's id is never leased again: a node deletes the run.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retire: bool,
}

/// Released again, a run's last lease answers as it did the first time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ReleaseResult {
    Released { ok: True },
    Lost { ok: False, error: LeaseLost },
}

/// The exclusive, fenced right to append to a run (§4.2).
#[async_trait]
pub trait Lease: Send + Sync {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult>;
    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult>;
    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult>;
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub run_id: Id,
    pub max: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckRequest {
    pub run_id: Id,
    pub input_ids: Vec<InputId>,
}

/// Inputs on their way into a run (§4.3): the executor's operations,
/// which a remote binding carries. Pushing is the node's.
#[async_trait]
pub trait Inbox: Send + Sync {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>>;
    async fn ack(&self, req: AckRequest) -> PortCall<()>;
}

macro_rules! json_bool {
    ($name:ident, $value:literal) => {
        /// The literal `
        #[doc = stringify!($value)]
        /// ` of a JSON union's discriminant.
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
        pub struct $name;

        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_bool($value)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                match bool::deserialize(deserializer)? {
                    $value => Ok($name),
                    _ => Err(serde::de::Error::custom(concat!(
                        "expected ",
                        stringify!($value)
                    ))),
                }
            }
        }
    };
}

json_bool!(True, true);
json_bool!(False, false);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_acquire_answer() {
        let held: AcquireResult = serde_json::from_str(r#"{"ok":false,"heldBy":"a"}"#).unwrap();
        assert!(matches!(held, AcquireResult::Held { .. }));
        let retired: AcquireResult =
            serde_json::from_str(r#"{"ok":false,"retired":true}"#).unwrap();
        assert!(matches!(retired, AcquireResult::Retired { .. }));
    }
}
