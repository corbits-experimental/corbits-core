//! The driven ports a director's intents reach (§4.4). A port answers its
//! ops as JSON, as an adapter over a wire would; the executor reads what it
//! answers against the op's shape before the log records it.

use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::PortError;
use crate::event::shapes::{InferenceOptions, InferenceSourceRef, ToolDefinition, Turn};
use crate::event::text::{Labels, Principal};
use crate::event::{Id, Op, PortResult};

/// The run and intent a driven call serves (§4.4).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortContext {
    pub run_id: Id,
    pub intent_id: Id,
    pub director_ref: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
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
    /// cancelled. `Err` is the port failing to answer at all, which the
    /// executor records as `port-error`.
    async fn call(
        &self,
        op: Op,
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
