//! This implementation as a testee of the shared, language-neutral rows:
//! each subject calls the library with what a row gives and shows what it
//! answered. Nothing here knows a row or its answer.

mod durable;
pub mod fixtures;
mod json;
mod log;
mod node;
mod parse;
mod protocol;
mod rows;
mod runs;
mod scenario;
mod shapes;
mod talk;
mod values;
mod workflow;

pub use rows::serve_rows;
pub use scenario::{matches, observe, serve_executor, Answer as ScenarioAnswer};
pub use talk::serve_conversations;

use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use corbits_core::event::{parse_event, Event, Failure};
use corbits_core::state::{fold, RunState};

/// What a subject shows, or what it threw.
type Shown = Result<Value, String>;
type Subject = fn(&Value) -> Shown;

/// The name `hello` answers.
const IMPLEMENTATION: &str = "rust";

pub(crate) fn read<T: DeserializeOwned>(given: &Value) -> Result<T, String> {
    serde_json::from_value(given.clone()).map_err(|error| format!("given: {error}"))
}

/// A text a row gives, so that a field it does not have is said and not
/// asked of the library as an empty one.
pub(crate) fn text<'a>(given: &'a Value, field: &str) -> Result<&'a str, String> {
    let held = given.get(field).and_then(Value::as_str);
    held.ok_or_else(|| format!("given: {field} is not a text"))
}

fn refused(code: &str) -> Value {
    json!({ "refused": { "code": code } })
}

/// A failure by its code, `null` for one that has none.
fn failed(failure: &Failure) -> Value {
    json!({ "refused": { "code": failure.code() } })
}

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
fn state_of(run: Option<&RunGiven>) -> Result<RunState, String> {
    run.map_or_else(|| Ok(RunState::default()), RunGiven::state)
}
