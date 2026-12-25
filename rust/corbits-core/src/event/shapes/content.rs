//! What a turn and a tool's result hold.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use super::shapes;
use super::tools::{ToolCall, ToolResult};
use super::{present, Object};
use crate::event::issues::nested;
use crate::event::number::JsNumber;
use crate::event::text::{BlobName, IsoTime, MediaType, NonEmpty};
use crate::event::words::{blocks_text, result_text};

/// Who a turn is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// The person or program the model answers, and every tool result.
    User,
    /// The model.
    Assistant,
    /// Instructions to the model.
    System,
}

shapes! {
    /// One turn of the conversation with a model.
    #[non_exhaustive]
    pub struct Turn => new {
        /// Who speaks. A tool result is a `user` turn.
        pub role: Role,
        /// What the turn says, in order.
        pub content: Vec<ContentBlock>,
        /// The model that wrote an assistant's turn.
        opt model: String,
        /// When the turn was written: by the inference adapter for a reply, by the
        /// director otherwise.
        pub at: IsoTime,
    }
}

/// Where a block's media is: bytes in the run's blobs, a provider's own file,
/// or a URL. The bytes are never in the event.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
#[non_exhaustive]
pub enum MediaSource {
    /// Bytes in the run's blobs, by their descriptor.
    Blob {
        /// The blob that holds the bytes.
        blob: BlobName,
        /// What the bytes are, `image/png`.
        #[serde(rename = "mediaType")]
        media_type: MediaType,
        /// How many bytes there are.
        size: u64,
    },
    /// A file the provider already holds.
    FileReference {
        /// What the file is, `application/pdf`.
        #[serde(rename = "mediaType")]
        media_type: MediaType,
        /// The provider's own name for the file.
        reference: String,
    },
    /// Content the provider fetches.
    Url {
        /// What is at the URL, `image/png`.
        #[serde(rename = "mediaType")]
        media_type: MediaType,
        /// Where the provider fetches it from.
        url: String,
    },
}

/// The blocks a `tool_result` holds: text and media.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
#[non_exhaustive]
pub enum ResultBlock {
    /// Prose.
    Text {
        /// What it says.
        text: String,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// An image.
    Image {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// A sound.
    Audio {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
    },
    /// A video.
    Video {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
    },
    /// A document.
    Document {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
        /// The document's title, as the model is told it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// What the document is about, as the model is told it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<String>,
    },
}

/// A block of a turn. A `signature` is the provider's and is sent back to it
/// unchanged.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
#[non_exhaustive]
pub enum ContentBlock {
    /// Prose.
    Text {
        /// What it says.
        text: String,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// The model's visible reasoning.
    Thinking {
        /// The reasoning, as text.
        thinking: String,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// Reasoning the provider returns only encrypted.
    RedactedThinking {
        /// The encrypted reasoning, sent back to the provider unchanged.
        data: String,
    },
    /// The model declined.
    Refusal {
        /// What it said, never empty: an empty one could not be told from a
        /// refusal whose text was lost.
        reason: NonEmpty,
    },
    /// An image.
    Image {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// A sound.
    Audio {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
    },
    /// A video.
    Video {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
    },
    /// A document.
    Document {
        /// Where its content is.
        #[serde(deserialize_with = "source")]
        source: MediaSource,
        /// The document's title, as the model is told it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// What the document is about, as the model is told it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<String>,
    },
    /// A passage the reply cites.
    Citation(Citation),
    /// The provider blocked output.
    SafetyRating {
        /// Why, in the provider's words.
        #[serde(rename = "blockReason")]
        block_reason: NonEmpty,
    },
    /// Code the provider runs on its side.
    CodeExecutionRequest {
        /// What the result names the request by.
        id: String,
        /// The source to run.
        code: String,
        /// The language of `code`, when the provider says.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        language: Option<String>,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// What that code did.
    CodeExecutionResult(CodeExecutionResult),
    /// The model asks for a tool to be run.
    ToolCall {
        /// What the result names the call by.
        id: String,
        /// The tool asked for.
        name: String,
        /// What the tool is given.
        arguments: Object,
        /// The provider's own signature, sent back to it unchanged.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// A call's result, as the model reads it.
    ToolResult {
        /// The `id` of the call.
        #[serde(rename = "callId")]
        call_id: String,
        /// What the model reads.
        #[serde(deserialize_with = "result_blocks")]
        content: Vec<ResultBlock>,
        /// For the application, and never shown to the model.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "present"
        )]
        detail: Option<Value>,
        /// Whether the tool failed; it did not when absent.
        #[serde(default, rename = "isError", skip_serializing_if = "Option::is_none")]
        is_error: Option<bool>,
    },
}

shapes! {
    /// What a part of the model's text rests on.
    #[non_exhaustive]
    pub struct Citation => new {
        /// The passage cited, in the source's words.
        pub cited_text: String,
        /// The document the passage is from.
        #[serde(deserialize_with = "source")]
        pub source: CitationSource,
        /// Where in the document the passage is, when the provider says.
        #[serde(deserialize_with = "location")]
        opt location: CitationLocation,
        /// Which part of the reply rests on it, when the provider says.
        #[serde(deserialize_with = "text_offset")]
        opt text_offset: Span,
    }

    /// The document cited.
    #[derive(Default)]
    #[non_exhaustive]
    pub struct CitationSource {
        /// The document's title, when the provider gives one.
        opt title: String,
        /// Where the document is, for one found on the web.
        opt uri: String,
        /// The document among those of the request, for one sent with it.
        opt document_ref: DocumentRef,
    }

    /// A document of the request, by its place among them.
    pub struct DocumentRef {
        /// Its place, as the provider gave it.
        pub index: JsNumber,
    }

    /// The part of the source cited, counted in `kind`.
    pub struct CitationLocation {
        /// What `start` and `end` count.
        pub kind: CitationKind,
        /// Where the part begins, as the provider gave it.
        pub start: JsNumber,
        /// Where the part ends, as the provider gave it.
        pub end: JsNumber,
    }
}

/// What a citation's location counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum CitationKind {
    /// Pages of the document.
    Page,
    /// Characters of its text.
    Char,
    /// Its content blocks.
    ContentBlock,
}

shapes! {
    /// The part of the model's text a citation is for.
    pub struct Span {
        /// Where the part begins, as the provider gave it.
        pub start: JsNumber,
        /// Where the part ends, as the provider gave it.
        pub end: JsNumber,
    }

    /// What code the provider ran for the model gave.
    #[non_exhaustive]
    pub struct CodeExecutionResult => new {
        /// The `id` of the `code_execution_request` it answers.
        pub request_id: String,
        /// How the run of the code ended.
        pub status: CodeStatus,
        /// What the code wrote to standard output.
        opt stdout: String,
        /// What the code wrote to standard error.
        opt stderr: String,
        /// The exit code, when the provider gives one.
        opt return_code: JsNumber,
        /// The provider's own word for how it ended.
        opt provider_outcome: String,
        /// Why the provider stopped the code, for one it did.
        opt abort_reason: String,
    }
}

/// How the provider's run of the code ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum CodeStatus {
    /// The code ran to its end.
    Ok,
    /// The code failed.
    Error,
    /// The code was stopped before its end.
    Aborted,
    /// The code ran out of time.
    Timeout,
}

/// What a call results in: a string, result blocks, or a JSON object.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum ResultContent {
    /// Prose.
    Text(String),
    /// The blocks of a tool result, so media reaches the model as media.
    Blocks(Vec<ResultBlock>),
    /// A structured value, which the model reads as JSON text.
    Structured(Object),
}

impl From<&str> for ResultContent {
    fn from(text: &str) -> Self {
        Self::Text(text.into())
    }
}

impl From<String> for ResultContent {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

/// An object as it is and a string as text; anything else as its JSON, its
/// numbers as every other reader of the log writes them.
impl From<Value> for ResultContent {
    fn from(value: Value) -> Self {
        match value {
            Value::String(text) => Self::Text(text),
            Value::Object(fields) => Self::Structured(fields),
            value => {
                let json = crate::refs::json_ref(&value).reference;
                Self::Text(json.trim_start_matches("json:").into())
            }
        }
    }
}

impl From<Vec<ResultBlock>> for ResultContent {
    fn from(blocks: Vec<ResultBlock>) -> Self {
        Self::Blocks(blocks)
    }
}

/// Read by what it is, so a block that is wrong is named by its place.
impl<'de> Deserialize<'de> for ResultContent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::String(text) => Ok(Self::Text(text)),
            Value::Object(fields) => Ok(Self::Structured(fields)),
            Value::Array(items) => blocks("", &items).map(Self::Blocks),
            _ => Err(serde::de::Error::custom(
                "must be a string, an array of blocks or an object",
            )),
        }
    }
}

impl ResultBlock {
    /// Prose.
    pub fn text(text: impl Into<String>) -> Self {
        Self::Text {
            text: text.into(),
            signature: None,
        }
    }

    /// An image.
    pub fn image(source: MediaSource) -> Self {
        let signature = None;
        Self::Image { source, signature }
    }
}

impl ContentBlock {
    /// Prose.
    pub fn text(text: impl Into<String>) -> Self {
        Self::Text {
            text: text.into(),
            signature: None,
        }
    }

    /// An image.
    pub fn image(source: MediaSource) -> Self {
        let signature = None;
        Self::Image { source, signature }
    }

    /// The call this block asks for, when it is a tool call.
    pub fn tool_call(&self) -> Option<ToolCall> {
        match self {
            Self::ToolCall {
                id,
                name,
                arguments,
                ..
            } => Some(ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
            }),
            _ => None,
        }
    }
}

impl Turn {
    /// What a person, or the program, says.
    pub fn user(text: impl Into<String>, at: IsoTime) -> Self {
        Self::new(Role::User, vec![ContentBlock::text(text)], at)
    }

    /// What the model says.
    pub fn assistant(text: impl Into<String>, at: IsoTime) -> Self {
        Self::new(Role::Assistant, vec![ContentBlock::text(text)], at)
    }

    /// The result of a call, as the model reads it.
    pub fn tool_result(result: ToolResult, at: IsoTime) -> Self {
        let content = match result.content {
            ResultContent::Blocks(blocks) => blocks,
            content => vec![ResultBlock::Text {
                text: result_text(&content),
                signature: None,
            }],
        };
        let block = ContentBlock::ToolResult {
            call_id: result.call_id,
            content,
            detail: result.detail,
            is_error: result.is_error,
        };
        Self::new(Role::User, vec![block], at)
    }

    /// Everything it says in words.
    pub fn text(&self) -> String {
        blocks_text(&self.content)
    }

    /// The calls it asks for.
    pub fn tool_calls(&self) -> Vec<ToolCall> {
        self.content
            .iter()
            .filter_map(ContentBlock::tool_call)
            .collect()
    }
}

fn blocks<E: serde::de::Error>(key: &str, items: &[Value]) -> Result<Vec<ResultBlock>, E> {
    let read = |(i, item)| nested(&format!("{key}[{i}]"), item);
    items.iter().enumerate().map(read).collect()
}

fn source<'de, D: Deserializer<'de>, T: DeserializeOwned>(deserializer: D) -> Result<T, D::Error> {
    nested(".source", &Value::deserialize(deserializer)?)
}

fn location<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<CitationLocation>, D::Error> {
    nested(".location", &Value::deserialize(deserializer)?)
}

fn text_offset<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Span>, D::Error> {
    nested(".textOffset", &Value::deserialize(deserializer)?)
}

fn result_blocks<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<ResultBlock>, D::Error> {
    blocks(".content", &Vec::deserialize(deserializer)?)
}
