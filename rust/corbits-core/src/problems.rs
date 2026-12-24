//! A refusal over HTTP: the status and body a Failure crosses the wire as,
//! and the Failure read back from them.

use serde::{Deserialize, Serialize};

use crate::event::Failure;

/// The body of every refusal.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Problem {
    /// What was refused, from a short list: `run ended`.
    pub error: String,
    /// The Failure's message; absent for a fault of the server's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

const PROBLEMS: [(&str, u16, &str); 17] = [
    ("invalid-request", 400, "bad request"),
    ("no-such-run", 404, "no such run"),
    ("not-found", 404, "not found"),
    ("denied", 403, "denied"),
    ("run-ended", 409, "run ended"),
    ("run-exists", 409, "run exists"),
    ("run-deleted", 410, "run deleted"),
    ("run-busy", 409, "run busy"),
    ("unknown-module", 409, "unknown module"),
    ("unsupported-format", 409, "unsupported format"),
    ("too-large", 413, "too large"),
    ("run-live", 409, "run live"),
    ("value-in-use", 409, "value in use"),
    ("values-inline", 409, "values inline"),
    ("run-erased", 409, "run erased"),
    ("blob-not-held", 409, "blob not held"),
    ("run-closed", 409, "run closed"),
];

/// The status and body a node answers `failure` with. A code the table does
/// not name is the server's fault, answered without its message.
pub fn problem_of(failure: &Failure) -> (u16, Problem) {
    let known = PROBLEMS
        .iter()
        .find(|(code, ..)| Some(*code) == failure.code());
    let (status, error, detail) = match known {
        Some((_, status, error)) => (*status, *error, Some(failure.message.clone())),
        None => (500, "internal error", None),
    };
    let error = error.into();
    (status, Problem { error, detail })
}

/// The Failure a refusal answers for: with the node's own code when the
/// table pairs its status and error, and with none for a 401 or a 500.
pub fn failure_of(status: u16, problem: &Problem) -> Failure {
    let code = PROBLEMS
        .iter()
        .find(|(_, known, error)| *known == status && *error == problem.error)
        .map(|(code, ..)| (*code).to_string());
    let message = match &problem.detail {
        Some(detail) => detail.clone(),
        None => format!("{} ({status})", problem.error),
    };
    Failure {
        message,
        code,
        rule: None,
        retryable: None,
        retry_after_ms: None,
    }
}
