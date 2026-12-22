//! Every shape of the remote binding and of the log, by name (§2, §4), and
//! whether a value is of it. A request a store takes is read leniently: a
//! key it does not declare is a newer caller's, and ignored. Every other
//! shape is closed.

use std::collections::BTreeMap;
use std::num::NonZeroU64;

use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::blobs::store::{ByteRange, PutResult};
use crate::event::decision::{ValuePosition, ValueRef};
use crate::event::input::ChildEnd;
use crate::event::issues;
use crate::event::number::read_integers;
use crate::event::shapes as s;
use crate::event::text::{BlobName, Id, IsoTime, Labels, MediaType, Name, NonEmpty, Principal};
use crate::event::{parse_event, parse_new_input, writes_back, Actor, NewEvent, NewInput};
use crate::problems::Problem;

macro_rules! request {
    ($(#[$meta:meta])* $name:ident { $($field:ident : $type:ty),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Debug, Serialize, Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct $name {
            $(
                #[serde(skip_serializing_if = "is_none")]
                pub $field: $type,
            )*
        }
    };
}

/// Whether a field is an absent optional one.
fn is_none<T: Serialize>(value: &T) -> bool {
    serde_json::to_value(value).is_ok_and(|value| value.is_null())
}

type Text = BTreeMap<String, String>;

request!(AppendRequest { run_id: Id, expected_seq: Option<u64>, lease: NonZeroU64, events: Vec<NewEvent> });
request!(ReadRequest { run_id: Id, from_seq: Option<NonZeroU64>, limit: Option<u64>, max_bytes: Option<NonZeroU64> });
request!(RunRequest { run_id: Id });
request!(ListRunsRequest { cursor: Option<String>, limit: Option<NonZeroU64>, live: Option<bool>, newest: Option<bool>, labels: Option<Text> });
request!(AcquireRequest {
    run_id: Id,
    executor_id: Name,
    ttl_ms: NonZeroU64
});
request!(RenewRequest {
    run_id: Id,
    lease: NonZeroU64,
    ttl_ms: NonZeroU64
});
request!(ReleaseRequest { run_id: Id, lease: NonZeroU64, unfinished: Option<bool>, retire: Option<bool> });
request!(WaitingRequest { limit: NonZeroU64, run_id: Option<Id> });
request!(PushRequest { run_id: Id, input: Input, not_before: Option<IsoTime> });
request!(PullRequest { run_id: Id, max: NonZeroU64, wait_ms: Option<u64>, max_bytes: Option<NonZeroU64> });
request!(AckRequest { run_id: Id, input_ids: Vec<String> });
request!(StartRequest {
    director_ref: Name, trigger: s::Trigger, director_hash: Option<NonEmpty>, pool: Option<Name>,
    schedule_to_start_ms: Option<NonZeroU64>, run_id: Option<Id>, principal: Option<Principal>,
    sigs: Option<s::Sigs>, labels: Option<Text>,
});
request!(CancelRequest { reason: NonEmpty, principal: Option<Principal>, sigs: Option<s::Sigs> });
request!(DirectorId {
    r#ref: Name,
    hash: NonEmpty
});
request!(ClaimRequest { format: NonZeroU64, max: u64, wait_ms: Option<u64>, directors: Option<Vec<DirectorId>>, previous: Option<Vec<DirectorId>> });
request!(BlobDescriptor {
    blob: BlobName,
    media_type: MediaType,
    size: u64
});
request!(PutBlobHead { run_id: Id, size: Option<u64> });
request!(GetBlobRequest { run_id: Id, blob: BlobName, range: Option<ByteRange>, stored: Option<True> });
request!(BlobHead { size: u64 });
request!(StatBlobsRequest { run_id: Id, ids: Vec<BlobName> });
request!(DeleteOnly { run_id: Id, ids: Option<Vec<BlobName>> });
request!(DeleteExcept { run_id: Id, except: Vec<BlobName> });
request!(EraseSome { values: Vec<ValueRef> });
request!(EraseUnnamed { unnamed: True });
request!(Envelope {
    v: Format, run_id: Id, seq: NonZeroU64, id: Id, at: IsoTime, causation_id: Option<Id>, actor: Actor,
    prev: Option<NonEmpty>, proof: Option<s::Proof>, blobs: Option<Vec<s::BlobEntry>>,
});

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum DeleteBlobsRequest {
    Except(DeleteExcept),
    Only(DeleteOnly),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum EraseRequest {
    Values(EraseSome),
    Unnamed(EraseUnnamed),
}

/// `true`, for a key that is given or left out.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct True(bool);

impl<'de> Deserialize<'de> for True {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        if bool::deserialize(deserializer)? {
            Ok(Self(true))
        } else {
            Err(D::Error::custom("must be true"))
        }
    }
}

/// The one format there is.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Format(u64);

impl<'de> Deserialize<'de> for Format {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match u64::deserialize(deserializer)? {
            crate::event::FORMAT => Ok(Self(crate::event::FORMAT)),
            v => Err(D::Error::custom(format!("format {v} is not one it reads"))),
        }
    }
}

/// An input read whole, unlike the `NewInput` an inbox hands on unread.
#[derive(Clone, Debug, Serialize)]
#[serde(transparent)]
pub struct Input(pub NewInput);

impl<'de> Deserialize<'de> for Input {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        parse_new_input(value.clone()).map_err(D::Error::custom)?;
        NewInput::new(value).map(Self).map_err(D::Error::custom)
    }
}

/// A closed shape: read strictly, and written back to see that nothing was
/// taken for what it is not.
pub fn closed<T: DeserializeOwned + Serialize>(mut value: Value) -> Result<T, String> {
    read_integers(&mut value);
    let read: T = issues::read(value.clone()).map_err(|issues| issues.to_string())?;
    writes_back(&value, &read).map_err(|error| error.to_string())?;
    Ok(read)
}

/// A request a store takes, the keys it does not declare left out.
pub fn lenient<T: DeserializeOwned + Serialize>(
    value: Value,
    declared: &[&str],
) -> Result<T, String> {
    let Value::Object(mut fields) = value else {
        return Err("must be an object".into());
    };
    fields.retain(|key, _| declared.contains(&key.as_str()));
    closed(Value::Object(fields))
}

/// The declared keys of each request a store takes.
pub mod keys {
    pub const APPEND: &[&str] = &["runId", "expectedSeq", "lease", "events"];
    pub const READ: &[&str] = &["runId", "fromSeq", "limit", "maxBytes"];
    pub const RUN: &[&str] = &["runId"];
    pub const LIST_RUNS: &[&str] = &["cursor", "limit", "live", "newest", "labels"];
    pub const ACQUIRE: &[&str] = &["runId", "executorId", "ttlMs"];
    pub const RENEW: &[&str] = &["runId", "lease", "ttlMs"];
    pub const RELEASE: &[&str] = &["runId", "lease", "unfinished", "retire"];
    pub const WAITING: &[&str] = &["limit", "runId"];
    pub const PUSH: &[&str] = &["runId", "input", "notBefore"];
    pub const PULL: &[&str] = &["runId", "max", "waitMs", "maxBytes"];
    pub const ACK: &[&str] = &["runId", "inputIds"];
    pub const START: &[&str] = &[
        "directorRef",
        "trigger",
        "directorHash",
        "pool",
        "scheduleToStartMs",
        "runId",
        "principal",
        "sigs",
        "labels",
    ];
    pub const PROBLEM: &[&str] = &["error", "detail"];
}

/// Whether `value` is a `shape`, or `None` when there is no such shape.
pub fn check(shape: &str, value: Value) -> Option<Result<(), String>> {
    fn of<T: DeserializeOwned + Serialize>(value: Value) -> Result<(), String> {
        closed::<T>(value).map(drop)
    }
    fn open<T: DeserializeOwned + Serialize>(value: Value, keys: &[&str]) -> Result<(), String> {
        lenient::<T>(value, keys).map(drop)
    }
    Some(match shape {
        "AbandonedRequest" | "WaitingRequest" => open::<WaitingRequest>(value, keys::WAITING),
        "AckRequest" => open::<AckRequest>(value, keys::ACK),
        "AcquireRequest" => open::<AcquireRequest>(value, keys::ACQUIRE),
        "AppendRequest" => open::<AppendRequest>(value, keys::APPEND),
        "Attachment" => of::<s::Attachment>(value),
        "BlobDescriptor" => of::<BlobDescriptor>(value),
        "BlobEntry" => of::<s::BlobEntry>(value),
        "BlobHead" => of::<BlobHead>(value),
        "BlobName" => of::<BlobName>(value),
        "ByteRange" => of::<ByteRange>(value),
        "CancelRequest" => of::<CancelRequest>(value),
        "ChildEnd" => of::<ChildEnd>(value),
        "ClaimRequest" => of::<ClaimRequest>(value),
        "ContentBlock" => of::<s::ContentBlock>(value),
        "CredentialHandle" | "RunId" => of::<Id>(value),
        "DeleteBlobsRequest" => of::<DeleteBlobsRequest>(value),
        "DeleteRunRequest" | "HeadRequest" | "HolderRequest" => {
            open::<RunRequest>(value, keys::RUN)
        }
        "Envelope" => of::<Envelope>(value),
        "EraseRequest" => of::<EraseRequest>(value),
        "Event" => parse_event(value).map(drop).map_err(|e| e.to_string()),
        "Failure" => of::<s::Failure>(value),
        "GateAnswer" => of::<s::GateAnswer>(value),
        "GetBlobRequest" => of::<GetBlobRequest>(value),
        "GrantRef" => of::<s::GrantRef>(value),
        "InboundMessage" => of::<s::InboundMessage>(value),
        "InferenceOptions" => of::<s::InferenceOptions>(value),
        "InferenceSourceRef" => of::<s::InferenceSourceRef>(value),
        "IsoTime" => of::<IsoTime>(value),
        "Labels" => of::<Labels>(value),
        "ListRunsRequest" => open::<ListRunsRequest>(value, keys::LIST_RUNS),
        "MediaType" => of::<MediaType>(value),
        "ModuleRef" => of::<s::ModuleRef>(value),
        "Name" => of::<Name>(value),
        "NewEvent" => of::<NewEvent>(value),
        "NewInput" => of::<Input>(value),
        "OutboundMessage" => of::<s::OutboundMessage>(value),
        "Problem" => open::<Problem>(value, keys::PROBLEM),
        "Proof" => of::<s::Proof>(value),
        "PullRequest" => open::<PullRequest>(value, keys::PULL),
        "PushRequest" => open::<PushRequest>(value, keys::PUSH),
        "PutBlobHead" => of::<PutBlobHead>(value),
        "PutBlobResult" => of::<PutResult>(value),
        "ReadRequest" => open::<ReadRequest>(value, keys::READ),
        "ReleaseRequest" => open::<ReleaseRequest>(value, keys::RELEASE),
        "RenewRequest" => open::<RenewRequest>(value, keys::RENEW),
        "ResultContent" => of::<s::ResultContent>(value),
        "SendReceipt" => of::<s::SendReceipt>(value),
        "SidecarSpec" => of::<s::SidecarSpec>(value),
        "Sigs" => of::<s::Sigs>(value),
        "SourceUsage" => of::<s::SourceUsage>(value),
        "StartRequest" => open::<StartRequest>(value, keys::START),
        "StatBlobsRequest" => of::<StatBlobsRequest>(value),
        "StopReason" => of::<s::StopReason>(value),
        "TokenUsage" => of::<s::TokenUsage>(value),
        "ToolCall" => of::<s::ToolCall>(value),
        "ToolDefinition" => of::<s::ToolDefinition>(value),
        "ToolResult" => of::<s::ToolResult>(value),
        "Trigger" => of::<s::Trigger>(value),
        "Turn" => of::<s::Turn>(value),
        "ValuePosition" => of::<ValuePosition>(value),
        "ValueRef" => of::<ValueRef>(value),
        _ => return None,
    })
}
