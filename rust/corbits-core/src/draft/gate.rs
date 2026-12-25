//! A gate as a director opens it.

use std::time::Duration;

use serde_json::Value;

use crate::event::decision::{GateOpened, GateType};
use crate::event::shapes::ToolCall;
use crate::event::Id;

/// A question for a person: see [`Draft::open_gate`](super::Draft::open_gate).
#[derive(Clone, Debug)]
#[must_use = "a gate asks nobody until it is opened: run.open_gate(..)"]
pub struct Gate {
    pub(crate) opened: Result<GateOpened, String>,
    pub(crate) expires_after: Option<Duration>,
}

impl Gate {
    fn new(name: &str, gate_type: GateType) -> Self {
        let id = Id::new(name).map_err(|why| format!("gate {name:?}: {why}"));
        Self {
            opened: id.map(|id| GateOpened::new(id, gate_type)),
            expires_after: None,
        }
    }

    /// A gate that is answered yes or no.
    pub fn approval(name: &str) -> Self {
        Self::new(name, GateType::Approval)
    }

    /// A gate that is answered with content.
    pub fn answer(name: &str) -> Self {
        Self::new(name, GateType::Answer)
    }

    fn with(mut self, set: impl FnOnce(&mut GateOpened)) -> Self {
        if let Ok(opened) = &mut self.opened {
            set(opened);
        }
        self
    }

    /// What the person is shown.
    pub fn request(self, request: impl Into<Value>) -> Self {
        let request = request.into();
        self.with(|gate| gate.request = Some(request))
    }

    /// Why they are asked.
    pub fn reason(self, reason: impl Into<String>) -> Self {
        let reason = reason.into();
        self.with(|gate| gate.reason = Some(reason))
    }

    /// The tool call it holds back.
    pub fn call(self, call: ToolCall) -> Self {
        self.with(|gate| gate.call = Some(call))
    }

    /// How long it waits for an answer before [`On::Expired`](super::On::Expired).
    pub fn expires_after(self, wait: Duration) -> Self {
        Self {
            expires_after: Some(wait),
            ..self
        }
    }
}
