//! A director's `decide` in Rust: the run's state and one cause in, the
//! commands out. The host gives it `(state, cause)` as a JSON list, so it is
//! a function of a tuple:
//!
//! ```ignore
//! fn decide((state, cause): (State, Cause)) -> Result<Vec<Command>, String> { ... }
//! corbits_fn::export!(decide);
//! ```
//!
//! These are the parts of the protocol's `RunState`, `Cause` and `Command`
//! a director that calls tools reads and writes; anything else
//! of the cause is kept as JSON.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What a decision is made on.
#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Cause {
    Started { at: String },
    Input { event: Value },
    Outcome { event: Outcome },
}

/// The outcome of a call the director issued.
#[derive(Deserialize, Debug)]
pub struct Outcome {
    pub kind: String,
    pub data: OutcomeData,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OutcomeData {
    pub intent_id: String,
    pub result: PortResult,
}

#[derive(Deserialize, Debug)]
pub struct PortResult {
    pub ok: bool,
    #[serde(default)]
    pub output: Value,
    pub error: Option<Failure>,
}

impl Outcome {
    /// What the port answered, or why it failed.
    ///
    /// # Errors
    ///
    /// The port's failure, when the call failed.
    pub fn result(&self) -> Result<&Value, Failure> {
        match (&self.data.result.ok, &self.data.result.error) {
            (true, _) => Ok(&self.data.result.output),
            (false, Some(error)) => Err(error.clone()),
            (false, None) => Err(Failure::new("the port failed and said nothing")),
        }
    }

    /// What a tool returned (`outcome.tools.run`), as the type it is read as.
    ///
    /// # Errors
    ///
    /// The port's failure, or why the content is not a `T`.
    pub fn tool_content<T: for<'de> Deserialize<'de>>(&self) -> Result<T, Failure> {
        let content = &self.result()?["result"]["content"];
        T::deserialize(content).map_err(|why| Failure::new(format!("tool content: {why}")))
    }
}

/// The run as the director sees it: here, what it was started with.
#[derive(Deserialize, Debug)]
pub struct State {
    pub status: Status,
}

#[derive(Deserialize, Debug)]
pub struct Status {
    pub trigger: Option<Trigger>,
}

#[derive(Deserialize, Debug)]
pub struct Trigger {
    #[serde(default)]
    pub payload: Value,
}

impl State {
    /// The run's input (its trigger's payload), as the type it is read as.
    ///
    /// # Errors
    ///
    /// Why the payload is not a `T`.
    pub fn input<T: for<'de> Deserialize<'de>>(&self) -> Result<T, String> {
        let payload = self
            .status
            .trigger
            .as_ref()
            .map_or(&Value::Null, |t| &t.payload);
        T::deserialize(payload).map_err(|why| format!("run input: {why}"))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Failure {
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl Failure {
    #[must_use]
    pub fn new(message: impl Into<String>) -> Failure {
        Failure {
            message: message.into(),
            code: None,
        }
    }
}

/// What a decision answers with.
#[derive(Serialize, Debug)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Command {
    Issue {
        port: String,
        op: String,
        input: Value,
    },
    Complete {
        output: Ref,
    },
    Fail {
        error: Failure,
    },
}

/// A value as the log holds it (`json:` and its JSON).
#[derive(Serialize, Debug)]
pub struct Ref {
    #[serde(rename = "ref")]
    pub reference: String,
}

impl Command {
    /// Run a tool with these arguments; its outcome is the next cause.
    #[must_use]
    pub fn run_tool(call_id: &str, name: &str, arguments: impl Serialize) -> Command {
        let call = serde_json::json!({ "id": call_id, "name": name, "arguments": arguments });
        Command::Issue {
            port: "tools".into(),
            op: "run".into(),
            input: serde_json::json!({ "call": call, "grants": [] }),
        }
    }

    /// End the run with this output.
    #[must_use]
    pub fn complete(output: &impl Serialize) -> Command {
        let text = serde_json::to_string(output).unwrap_or_else(|_| "null".into());
        Command::Complete {
            output: Ref {
                reference: format!("json:{text}"),
            },
        }
    }

    /// End the run as failed.
    #[must_use]
    pub fn fail(error: Failure) -> Command {
        Command::Fail { error }
    }
}
