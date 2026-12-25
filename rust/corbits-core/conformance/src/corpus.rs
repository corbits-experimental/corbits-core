//! Where the corpus is, and a run as its rows give one.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

use corbits_core::event::{parse_event, Event};
use corbits_core::state::{fold, RunState};

/// The corpus: the repository's, or the one `CORBITS_CONFORMANCE` names.
pub fn conformance_dir() -> PathBuf {
    let relative = "../../../packages/protocol/src/conformance";
    match std::env::var_os("CORBITS_CONFORMANCE") {
        Some(dir) => dir.into(),
        None => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative),
    }
}

/// A run as a row gives it: the first `length` events of a golden log, then
/// its own.
#[derive(Clone, Debug, Deserialize)]
pub struct RunGiven {
    #[serde(default)]
    log: Option<String>,
    #[serde(default)]
    length: Option<usize>,
    events: Vec<Value>,
}

impl RunGiven {
    /// The events as the row holds them, whether or not they parse.
    pub fn values(&self) -> Result<Vec<Value>, String> {
        let mut values = Vec::new();
        if let Some(log) = &self.log {
            let path = conformance_dir().join(format!("golden/{log}.jsonl"));
            let text = std::fs::read_to_string(&path)
                .map_err(|error| format!("{}: {error}", path.display()))?;
            let lines = text.lines().filter(|line| !line.trim().is_empty());
            for line in lines.take(self.length.unwrap_or(usize::MAX)) {
                values.push(serde_json::from_str(line).map_err(|error| error.to_string())?);
            }
        }
        values.extend(self.events.iter().cloned());
        Ok(values)
    }

    pub(crate) fn events(&self) -> Result<Vec<Event>, String> {
        let parse = |value| parse_event(value).map_err(|error| error.to_string());
        self.values()?.into_iter().map(parse).collect()
    }

    pub(crate) fn state(&self) -> Result<RunState, String> {
        Ok(fold(&self.events()?, None))
    }
}

/// The state of an optional run: an empty one's when there is none.
pub(crate) fn state_of(run: Option<&RunGiven>) -> Result<RunState, String> {
    run.map_or_else(|| Ok(RunState::default()), RunGiven::state)
}
