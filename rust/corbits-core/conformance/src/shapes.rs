//! Every shape of the remote binding and of the log, by name, and whether a
//! value is of it. The requests a store takes are the library's own; the
//! rest that no Rust API holds are declared here.

use std::collections::BTreeMap;
use std::num::NonZeroU64;

use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use corbits_core::blobs::store::ByteRange;
use corbits_core::event::decision::{ValuePosition, ValueRef};
use corbits_core::event::input::ChildEnd;
use corbits_core::event::shapes as s;
use corbits_core::event::text::{
    BlobName, Id, IsoTime, Labels, MediaType, Name, NonEmpty, Principal,
};
use corbits_core::event::{parse_event, parse_new_input, Actor, NewEvent, NewInput};
use corbits_core::ports::{
    AckRequest, AcquireRequest, AppendRequest, ListRunsRequest, PullRequest, ReadRequest,
    ReleaseRequest, RenewRequest, WaitingRequest,
};
use corbits_core::problems::Problem;
use corbits_core::wire_shapes::{closed, lenient};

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

/// Whether a field is an absent optional one. Written out to ask, as any
/// type may be a field.
fn is_none<T: Serialize>(value: &T) -> bool {
    serde_json::to_value(value).is_ok_and(|value| value.is_null())
}

type Text = BTreeMap<String, String>;

request!(RunRequest { run_id: Id });
request!(PushRequest { run_id: Id, input: Input, not_before: Option<IsoTime> });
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
request!(PutBlobResult {
    blob: BlobName,
    size: u64
});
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
            corbits_core::event::FORMAT => Ok(Self(corbits_core::event::FORMAT)),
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

/// Whether `value` is a `T` once the keys not in `declared` are left out.
fn open<T: DeserializeOwned + Serialize>(value: Value, declared: &[&str]) -> Result<(), String> {
    let Value::Object(mut fields) = value else {
        return Err("must be an object".into());
    };
    fields.retain(|key, _| declared.contains(&key.as_str()));
    of::<T>(Value::Object(fields))
}

fn of<T: DeserializeOwned + Serialize>(value: Value) -> Result<(), String> {
    closed::<T>(value)
        .map(drop)
        .map_err(|issues| issues.to_string())
}

/// Whether `value` is a request the library reads for a store.
fn asked<T: DeserializeOwned>(value: Value) -> Result<(), String> {
    lenient::<T>(value)
        .map(drop)
        .map_err(|issues| issues.to_string())
}

/// The declared keys of each request a store takes.
mod keys {
    pub const RUN: &[&str] = &["runId"];
    pub const PUSH: &[&str] = &["runId", "input", "notBefore"];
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
    Some(match shape {
        "AbandonedRequest" | "WaitingRequest" => asked::<WaitingRequest>(value),
        "AckRequest" => asked::<AckRequest>(value),
        "AcquireRequest" => asked::<AcquireRequest>(value),
        "AppendRequest" => asked::<AppendRequest>(value),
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
        "ListRunsRequest" => asked::<ListRunsRequest>(value),
        "MediaType" => of::<MediaType>(value),
        "ModuleRef" => of::<s::ModuleRef>(value),
        "Name" => of::<Name>(value),
        "NewEvent" => of::<NewEvent>(value),
        "NewInput" => of::<Input>(value),
        "OutboundMessage" => of::<s::OutboundMessage>(value),
        "Problem" => open::<Problem>(value, keys::PROBLEM),
        "Proof" => of::<s::Proof>(value),
        "PullRequest" => asked::<PullRequest>(value),
        "PushRequest" => open::<PushRequest>(value, keys::PUSH),
        "PutBlobHead" => of::<PutBlobHead>(value),
        "PutBlobResult" => of::<PutBlobResult>(value),
        "ReadRequest" => asked::<ReadRequest>(value),
        "ReleaseRequest" => asked::<ReleaseRequest>(value),
        "RenewRequest" => asked::<RenewRequest>(value),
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
