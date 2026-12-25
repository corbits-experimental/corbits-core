//! A tool as a model is told of it, a call of it, and what that resulted in.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::content::ResultContent;
use super::failure::{retry_after, Failure};
use super::shapes;
use super::{present, Object, Pending};
use crate::event::number::JsNumber;

shapes! {
    /// A call the model made, or a director makes, of a tool.
    pub struct ToolCall {
        /// What the call's result names it by.
        pub id: String,
        /// The tool called.
        pub name: String,
        /// What the tool is given, by its `input_schema`.
        pub arguments: Object,
    }

    /// A tool as the model is offered it.
    pub struct ToolDefinition {
        /// What a call names the tool by.
        pub name: String,
        /// What the model reads to choose the tool.
        pub description: String,
        /// A JSON Schema of a call's `arguments`.
        pub input_schema: Object,
    }

    /// What a tool call gave.
    #[non_exhaustive]
    pub struct ToolResult => new {
        /// The `id` of the call it is the result of.
        pub call_id: String,
        /// What the model reads.
        pub content: ResultContent,
        /// For the application, and never shown to the model.
        #[serde(deserialize_with = "present")]
        opt detail: Value,
        /// Whether the tool failed; it did not when absent.
        opt is_error: bool,
        /// Why a result with `is_error` failed.
        opt error: ToolError,
        /// Present when the call waits for an answer from outside: that answer
        /// becomes the result, and not this `content`.
        opt pending: Pending,
    }

    /// Why a tool failed, in a form a director can branch on. It is made
    /// [from](From) a [`Failure`], and a [`Failure`] is made from it.
    #[non_exhaustive]
    pub struct ToolError {
        /// What a director branches on.
        pub code: String,
        /// What a person reads.
        pub message: String,
        /// Whether the call may be made again; unsaid when absent.
        opt retryable: bool,
        /// The wait asked for before the call is made again, from 0 to a day.
        #[serde(deserialize_with = "retry_after")]
        opt retry_after_ms: JsNumber,
    }
}

/// One with no code is a `tool-error`, for a result's error has one. A `rule`
/// is left out: a tool breaks none of the kernel's.
impl From<Failure> for ToolError {
    fn from(why: Failure) -> Self {
        Self {
            code: why.code.unwrap_or_else(|| "tool-error".into()),
            message: why.message,
            retryable: why.retryable,
            retry_after_ms: why.retry_after_ms,
        }
    }
}

impl From<&ToolError> for Failure {
    fn from(why: &ToolError) -> Self {
        Self {
            retryable: why.retryable,
            retry_after_ms: why.retry_after_ms,
            ..Self::new(&why.code, why.message.clone())
        }
    }
}
