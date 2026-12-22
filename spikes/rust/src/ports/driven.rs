//! The driven ports a director's intents reach (§4.4). A port answers its
//! ops as JSON, as an adapter over a wire would; the executor reads what it
//! answers against the op's shape before the log records it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::PortError;
use crate::blobs::store::{BlobStore, ByteRange};
use crate::event::shapes::{InferenceOptions, InferenceSourceRef, ToolDefinition, Turn};
use crate::event::text::{Labels, Principal};
use crate::event::{Failure, Id, Op, PortResult};
use crate::state::RunState;

/// The run and intent a driven call serves (§4.4).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortContext {
    pub run_id: Id,
    pub intent_id: Id,
    pub director_ref: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
    /// The run that spawned this one, for an adapter that acts for a tree.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_run_id: Option<Id>,
    /// What a module's op is given to make its effect once under.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The run's bytes, to read those the input names and to answer some.
    #[serde(skip)]
    pub bytes: Bytes,
}

/// The bytes of one run, as one call of a port reaches them.
#[derive(Clone, Default)]
pub struct Bytes {
    blobs: Option<Arc<dyn BlobStore>>,
    run_id: String,
    handed: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl std::fmt::Debug for Bytes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the bytes of run {}", self.run_id)
    }
}

/// The name a port's answer gives bytes the run does not hold yet.
fn handed_name(index: usize) -> String {
    format!("handed-{index}")
}

impl Bytes {
    pub fn of(blobs: Option<Arc<dyn BlobStore>>, run_id: &str) -> Self {
        Self {
            blobs,
            run_id: run_id.into(),
            handed: Arc::default(),
        }
    }

    /// The bytes of a blob the run holds, or `absent`, which the port
    /// answers with.
    pub fn open(&self, blob: &str, range: Option<ByteRange>) -> Result<Vec<u8>, Failure> {
        let held = (self.blobs.as_ref()).and_then(|b| b.get(&self.run_id, blob, range, false));
        held.map(|body| body.bytes).ok_or_else(|| {
            let run_id = &self.run_id;
            Failure::new("absent", format!("run {run_id} does not hold blob {blob}"))
        })
    }

    /// Bytes to answer with: the descriptor to put in the output, which the
    /// executor names once it has put them into the run.
    ///
    /// # Panics
    ///
    /// Never: nothing panics holding the lock.
    pub fn hand(&self, bytes: Vec<u8>, media_type: &str) -> Value {
        let mut handed = self.handed.lock().expect("never poisoned");
        let descriptor = json!({
            "blob": handed_name(handed.len()), "mediaType": media_type, "size": bytes.len(),
        });
        handed.push(bytes);
        descriptor
    }

    /// The output with every block of handed bytes naming the blob they were
    /// put as.
    pub(crate) fn put_handed(&self, output: Value) -> Result<Value, Failure> {
        let handed = std::mem::take(&mut *self.handed.lock().expect("never poisoned"));
        if handed.is_empty() {
            return Ok(output);
        }
        let Some(blobs) = &self.blobs else {
            return Err(Failure::new(
                "port-error",
                "the port answered bytes and this executor has no blob store",
            ));
        };
        let mut names = HashMap::new();
        for (index, bytes) in handed.iter().enumerate() {
            let put = blobs
                .put(&self.run_id, Some(bytes.len() as u64), bytes)
                .map_err(|error| Failure::new("port-error", error.to_string()))?;
            names.insert(handed_name(index), put.blob);
        }
        Ok(named(output, &names))
    }
}

/// `output` with each `blob` that is a key of `names` renamed to its value.
fn named(output: Value, names: &HashMap<String, String>) -> Value {
    match output {
        Value::Array(items) => items.into_iter().map(|item| named(item, names)).collect(),
        Value::Object(fields) => {
            let field = |(key, value): (String, Value)| {
                let name = (value.as_str()).filter(|_| key == "blob");
                match name.and_then(|name| names.get(name)) {
                    Some(blob) => (key, json!(blob)),
                    None => (key, named(value, names)),
                }
            };
            fields.into_iter().map(field).collect()
        }
        other => other,
    }
}

impl PortContext {
    /// The context of a call for an intent of the run, once it has started.
    pub fn of(state: &RunState, intent_id: Id) -> Option<Self> {
        let status = &state.status;
        Some(Self {
            run_id: status.run_id.clone()?,
            intent_id,
            director_ref: status.director_ref.clone()?,
            principal: status.principal.clone(),
            labels: status.labels.clone(),
            parent_run_id: state.parent_run_id().and_then(|id| Id::new(id).ok()),
            key: None,
            bytes: Bytes::default(),
        })
    }
}

/// What `inference.complete` receives: the issued input with its
/// conversation hydrated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InferenceInput {
    pub source: InferenceSourceRef,
    pub turns: Vec<Turn>,
    pub tools: Vec<ToolDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<InferenceOptions>,
}

/// A driven port: `(input, context, signal) => Promise<PortResult>` for
/// each op it serves.
#[async_trait]
pub trait DrivenPort: Send + Sync {
    /// Answers one call of `op`, and `aborted` at once when `signal` is
    /// cancelled: the executor waits for the answer, which may tell of an
    /// effect that landed as the signal came. `Err` is the port failing to answer at all, which the
    /// executor records as `port-error`.
    async fn call(
        &self,
        op: Op,
        input: Value,
        context: PortContext,
        signal: CancellationToken,
    ) -> Result<PortResult<Value>, PortError>;
}

/// What serves a module's ops, beside the kernel's driven ports.
#[async_trait]
pub trait ModuleAdapter: Send + Sync {
    fn serves(&self, op: &str) -> bool;

    /// Answers one call of `op`, as a driven port does. The context's `key`
    /// is the one to make the effect once under.
    async fn call(
        &self,
        op: &str,
        input: Value,
        context: PortContext,
        signal: CancellationToken,
    ) -> Result<PortResult<Value>, PortError>;
}

/// The driven ports a node gives its executor, by port name.
#[derive(Clone, Default)]
pub struct DrivenPorts(HashMap<&'static str, Arc<dyn DrivenPort>>);

impl DrivenPorts {
    /// These ports with `port` (`inference`, `tools`, ...) served by `adapter`.
    pub fn with(mut self, port: &'static str, adapter: Arc<dyn DrivenPort>) -> Self {
        self.0.insert(port, adapter);
        self
    }

    pub fn get(&self, port: &str) -> Option<Arc<dyn DrivenPort>> {
        self.0.get(port).cloned()
    }
}
