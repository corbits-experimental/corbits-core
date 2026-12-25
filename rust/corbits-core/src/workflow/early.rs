//! What comes to a run from outside, before or after a step asks for it.

use serde_json::Value;

use super::book::Book;
use super::format::What;
use crate::event::decision::SignalWait;
use crate::event::{Decision, Id, InputId};

/// What came for a step before it began.
pub(super) struct Early {
    pub said: Value,
    /// Of a message or a module's input: the kernel holds an early signal by
    /// its own id alone.
    pub input_id: Option<InputId>,
}

impl What {
    /// The kind of input the step takes, where it takes one.
    pub fn input_kind(&self) -> Option<&str> {
        match self {
            What::Message {} => Some("input.message"),
            What::Input(input) => Some(&input.kind),
            _ => None,
        }
    }

    /// The signal the kernel has the step wait for. A message and a module's
    /// input are ones named for their kind.
    pub fn awaits(&self, step: &Id) -> Option<SignalWait> {
        let (signal_name, correlation_id) = match self {
            What::Signal(signal) => (signal.name.clone(), signal.of.clone()),
            _ => (self.input_kind()?.into(), None),
        };
        Some(SignalWait {
            step_id: Some(step.clone()),
            signal_name,
            correlation_id,
        })
    }
}

impl Book<'_> {
    /// What came for this that no step has taken.
    pub fn early(&self, what: &What) -> Option<Early> {
        if let What::Signal(asked) = what {
            let mut early = self.state.signals.unmatched.iter();
            let found = early.find(|signal| {
                signal.signal_name == asked.name && signal.correlation_id == asked.of
            })?;
            return Some(Early {
                said: found.payload.clone(),
                input_id: None,
            });
        }
        let kind = what.input_kind()?;
        let mut kept = self.known.held.kept.iter();
        let found = kept.find(|kept| kept.kind == kind)?;
        Some(Early {
            said: found.data.clone().unwrap_or_default(),
            input_id: InputId::new(found.input_id.as_str()).ok(),
        })
    }

    pub fn await_input(&mut self, step: &Id, what: &What) {
        if let Some(wait) = what.awaits(step) {
            self.append(Decision::SignalAwaited(wait));
        }
    }

    pub fn await_no_more(&mut self, step: &Id) {
        let awaited = self.state.signals.awaited.iter();
        let own = awaited.filter(|wait| wait.step_id.as_ref() == Some(step));
        for wait in own.cloned().collect::<Vec<_>>() {
            self.append(Decision::SignalAbandoned(wait));
        }
    }
}
