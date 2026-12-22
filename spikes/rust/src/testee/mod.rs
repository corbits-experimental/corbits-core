//! This implementation as a testee of the shared, language-neutral rows:
//! each subject calls the library with what a row gives and shows what it
//! answered. Nothing here knows a row or its answer.

pub mod fixtures;
mod log;
mod node;
mod parse;
mod protocol;
mod rows;
mod runs;
mod scenario;
mod talk;
mod values;

pub use rows::serve_rows;
pub use scenario::{matches, observe, serve_executor, Answer as ScenarioAnswer};
pub use talk::serve_conversations;

use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::event::{parse_event, Event, Failure};
use crate::state::{fold, RunState};

/// What a subject shows, or what it threw.
type Shown = Result<Value, String>;
type Subject = fn(&Value) -> Shown;

pub(crate) fn read<T: DeserializeOwned>(given: &Value) -> Result<T, String> {
    serde_json::from_value(given.clone()).map_err(|error| format!("given: {error}"))
}

fn refused(code: &str) -> Value {
    json!({ "refused": { "code": code } })
}

fn code_of(failure: &Failure) -> &str {
    failure.code().unwrap_or("port-error")
}

/// The corpus, whose golden logs a row names as its input.
pub fn conformance_dir() -> PathBuf {
    let relative = "../../packages/protocol/src/conformance";
    match std::env::var_os("INTERCHANGE_CONFORMANCE") {
        Some(dir) => dir.into(),
        None => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative),
    }
}

/// A run as a row gives it: the first `length` events of a golden log, then
/// its own.
#[derive(Clone, Debug, Deserialize)]
pub(crate) struct RunGiven {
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

    pub fn events(&self) -> Result<Vec<Event>, String> {
        let parse = |value| parse_event(value).map_err(|error| error.to_string());
        self.values()?.into_iter().map(parse).collect()
    }

    pub fn state(&self) -> Result<RunState, String> {
        Ok(fold(&self.events()?, None))
    }
}

/// The state of an optional run: an empty one's when there is none.
fn state_of(run: Option<&RunGiven>) -> Result<RunState, String> {
    run.map_or_else(|| Ok(RunState::default()), RunGiven::state)
}
