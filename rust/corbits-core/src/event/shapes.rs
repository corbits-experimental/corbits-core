//! The payload shapes of §3 and §4.11. Every shape is closed: a key it does
//! not declare is refused.
//!
//! The `Deserialize` of a shape on its own is more lenient than the format
//! in two ways: it takes a `null` for an absent key and an array for an
//! object. `parse_event`, `parse_new_event`, `parse_new_input` and
//! `Payload::parse` refuse both, and are how a value from outside is read.
//!
//! A shape with optional keys gains more of them between versions, so it is
//! made with `new` from its required keys, or with `default` when it has
//! none, and the optional ones are set on it.

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use super::issues::nested;
use super::number::JsNumber;
use super::text::{BlobName, Id, IsoTime, MediaType, MessageId, ModuleName, NonEmpty, Principal};
use super::words::{blocks_text, result_text};
use crate::in_words::debug_in_words;
use crate::values::{read_text, DENIED, UNEXPECTED};

/// A JSON object, the type of an open slot that must be one.
pub type Object = Map<String, Value>;

/// Reads an optional key that is present: for a slot typed `unknown`, a
/// `null` there is a value, apart from the key being absent.
pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// `new` for a shape with optional keys: from its required ones, every
/// optional one absent.
///
/// `with_required! { StepBy(step_id: Id) { by } }` expands to
/// `StepBy::new(step_id: Id) -> StepBy` with `by` as `None`.
macro_rules! with_required {
    ($($name:ident($($field:ident: $ty:ty),+) { $($optional:ident),+ })+) => {$(
        impl $name {
            /// One of its required keys alone, every optional one absent.
            pub fn new($($field: $ty),+) -> Self {
                Self { $($field,)+ $($optional: None,)+ }
            }
        }
    )+};
}

pub(super) use with_required;

with_required! {
    BlobEntry(path: String, blob: BlobName, size: u64) { media_type }
    Turn(role: Role, content: Vec<ContentBlock>, at: IsoTime) { model }
    Citation(cited_text: String, source: CitationSource) { location, text_offset }
    CodeExecutionResult(request_id: String, status: CodeStatus) { stdout, stderr, return_code, provider_outcome, abort_reason }
    ToolResult(call_id: String, content: ResultContent) { detail, is_error, error, pending }
    InferenceSourceRef(source_id: String) { model }
    SourceUsage(source_id: String, usage: TokenUsage) { model }
    Thinking(enabled: bool) { budget_tokens }
    OutboundMessage(to: Recipients) { cc, reply_to, subject, content, payload, attachments, in_reply_to, references, correlation_id }
}

/// The source of this id, with the model left to the adapter.
impl From<&str> for InferenceSourceRef {
    fn from(source_id: &str) -> Self {
        Self::new(source_id.into())
    }
}

impl From<String> for InferenceSourceRef {
    fn from(source_id: String) -> Self {
        Self::new(source_id)
    }
}

impl From<&String> for InferenceSourceRef {
    fn from(source_id: &String) -> Self {
        source_id.as_str().into()
    }
}

/// `{ ref }`: a value outside the event that carries it (§3.7).
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ref {
    /// `text:<string>` or `json:<JSON>`. [`read_ref`](crate::refs::read_ref)
    /// reads it, and any other scheme is refused there and not here.
    #[serde(rename = "ref")]
    pub reference: String,
}

impl Ref {
    /// A `text:` ref to prose. [`json_ref`](crate::refs::json_ref) makes one
    /// to a structured value.
    pub fn text(text: &str) -> Self {
        Self {
            reference: format!("text:{text}"),
        }
    }
}

/// Why something did not work, as the log records it and as every refusal
/// answers.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct Failure {
    /// What a person reads. No reader branches on it.
    pub message: String,
    /// What a reader branches on. Any string, some of which the format gives a
    /// meaning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// The transition rule a refusal broke (§6), by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Whether what failed may be tried again; unsaid when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    /// The wait asked for before a retry, from 0 to a day.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "retry_after"
    )]
    pub retry_after_ms: Option<JsNumber>,
}

fn retry_after<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<JsNumber>, D::Error> {
    let ms = JsNumber::deserialize(deserializer)?;
    if (0.0..=86_400_000.0).contains(&ms.get()) {
        Ok(Some(ms))
    } else {
        Err(serde::de::Error::custom(
            "retryAfterMs must be from 0 to 86400000",
        ))
    }
}

impl Failure {
    /// A failure with a code a reader can branch on.
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            rule: None,
            retryable: None,
            retry_after_ms: None,
        }
    }

    /// The failure of an error: its message, and that of each error that
    /// caused it, joined by `: `.
    pub fn caused_by(code: &str, error: &dyn std::error::Error) -> Self {
        let mut message = error.to_string();
        let mut source = error.source();
        while let Some(cause) = source {
            let said = cause.to_string();
            // Some errors repeat their source in their own words.
            if !message.contains(&said) {
                message = format!("{message}: {said}");
            }
            source = cause.source();
        }
        Self::new(code, message)
    }

    /// The code, or `None` when whoever failed gave none.
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    /// Whether the process died during the call: nobody knows whether it had
    /// its effect.
    pub fn is_interrupted(&self) -> bool {
        self.code() == Some("interrupted")
    }

    /// The failure, saying whether what failed may be tried again.
    #[must_use]
    pub fn with_retryable(self, retryable: bool) -> Self {
        Self {
            retryable: Some(retryable),
            ..self
        }
    }

    /// The failure, saying how long to wait before what failed is tried
    /// again, to the next whole millisecond: a day for any longer wait, which
    /// is the most a failure can ask for. A wait longer than the backoff of
    /// whoever tries again is kept to.
    #[must_use]
    pub fn with_retry_after(self, wait: Duration) -> Self {
        const DAY: u32 = 86_400_000;
        let ms = wait.as_nanos().div_ceil(1_000_000);
        let ms = u32::try_from(ms).map_or(DAY, |ms| ms.min(DAY));
        Self {
            retry_after_ms: Some(ms.into()),
            ..self
        }
    }

    /// The failure, naming the transition rule that was broken.
    #[must_use]
    pub fn with_rule(self, rule: impl Into<String>) -> Self {
        Self {
            rule: Some(rule.into()),
            ..self
        }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.code {
            Some(code) => write!(f, "{code}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

/// In words, as it is displayed, and then what those leave out: `main` shows an
/// `Err` so. The text is for people, and may change in any release.
///
/// ```
/// # use corbits_core::Failure;
/// let declined = Failure::new("card-declined", "no money on it").with_retryable(false);
/// assert_eq!(format!("{declined:?}"), "card-declined: no money on it (retryable: false)");
/// ```
impl std::fmt::Debug for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let no_code = self.code.is_none().then(|| "no code".to_owned());
        let rule = self.rule.as_ref().map(|rule| format!("rule: {rule}"));
        let retryable = self.retryable.map(|may| format!("retryable: {may}"));
        let wait = self.retry_after_ms.map(JsNumber::get);
        let wait = wait.map(|ms| format!("retry after {ms} ms"));
        let more = [no_code, rule, retryable, wait].into_iter().flatten();
        let more: Vec<String> = more.collect();
        write!(f, "{self}")?;
        if more.is_empty() {
            return Ok(());
        }
        write!(f, " ({})", more.join(", "))
    }
}

impl std::error::Error for Failure {}

/// An error that always means the same, so `?` may give it its code. Of any
/// other only who calls knows what it means.
#[doc(hidden)]
// Of a failed `?` the compiler shows the label alone.
#[diagnostic::on_unimplemented(
    label = "say what failed by a code of yours: `.map_err(|why| Failure::caused_by(\"bad-date\", &why))?`"
)]
pub trait Coded: std::error::Error {
    const CODE: &'static str;
}

/// `invalid-json`: text that is no JSON, or JSON of another type.
impl Coded for serde_json::Error {
    const CODE: &'static str = "invalid-json";
}

/// Made by `?` of a `serde_json::Error`, as `invalid-json`, and of a
/// [`PortError`](crate::ports::PortError), as `port-error`. Any other error
/// is given a code by [`Failure::caused_by`].
impl<E: Coded> From<E> for Failure {
    fn from(error: E) -> Self {
        Self::caused_by(E::CODE, &error)
    }
}

/// A signature, and the key it is checked with.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proof {
    /// The public key, named by its algorithm: `ed25519-<base64>`.
    pub key: NonEmpty,
    /// What the key's algorithm produced over the statement signed.
    pub sig: NonEmpty,
}

/// The most signatures an input carries.
pub const MAX_SIGS: usize = 8;

/// What a caller signed of a run or an input it sent, 1 to [`MAX_SIGS`]
/// signatures: a claim for a reader of the log to check, which the node
/// does not and a director is never handed.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Sigs(Vec<Proof>);

/// No signatures, or more than an input carries.
#[derive(Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("sigs must hold 1 to {MAX_SIGS} signatures, not {0}")]
pub struct WrongSigCount(usize);

debug_in_words!(WrongSigCount);

impl Sigs {
    /// The signatures, or [`WrongSigCount`] when there are none or more
    /// than [`MAX_SIGS`].
    pub fn new(sigs: Vec<Proof>) -> Result<Self, WrongSigCount> {
        if (1..=MAX_SIGS).contains(&sigs.len()) {
            Ok(Self(sigs))
        } else {
            Err(WrongSigCount(sigs.len()))
        }
    }

    /// The signatures, in the order the caller gave them.
    pub fn as_slice(&self) -> &[Proof] {
        &self.0
    }

    /// Each signature, in the order the caller gave them.
    pub fn iter(&self) -> std::slice::Iter<'_, Proof> {
        self.0.iter()
    }
}

impl TryFrom<Vec<Proof>> for Sigs {
    type Error = WrongSigCount;
    fn try_from(sigs: Vec<Proof>) -> Result<Self, WrongSigCount> {
        Self::new(sigs)
    }
}

impl<'a> IntoIterator for &'a Sigs {
    type Item = &'a Proof;
    type IntoIter = std::slice::Iter<'a, Proof>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

impl<'de> Deserialize<'de> for Sigs {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(Vec::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// A value of an event that is in the run's blobs, and where in `data` it
/// belongs.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct BlobEntry {
    /// The value's JSON Pointer within the event's `data`.
    pub path: String,
    /// The blob that holds the value.
    pub blob: BlobName,
    /// The bytes of the value's canonical JSON, or of the bytes themselves.
    pub size: u64,
    /// Present for bytes a payload names by descriptor; absent for a
    /// spilled value.
    #[serde(default, rename = "mediaType", skip_serializing_if = "Option::is_none")]
    pub media_type: Option<MediaType>,
}

/// The `blobs` of an event: the values that left it, at least one, since an
/// event none left has no such key.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Blobs(Vec<BlobEntry>);

/// An empty list where the format wants the key left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("must hold at least one entry")]
pub struct NoEntries;

impl Blobs {
    /// The entries, or [`NoEntries`] when there are none.
    pub fn new(entries: Vec<BlobEntry>) -> Result<Self, NoEntries> {
        if entries.is_empty() {
            Err(NoEntries)
        } else {
            Ok(Self(entries))
        }
    }

    /// The entries, in the order the event lists them.
    pub fn as_slice(&self) -> &[BlobEntry] {
        &self.0
    }

    /// Each entry, in the order the event lists them.
    pub fn iter(&self) -> std::slice::Iter<'_, BlobEntry> {
        self.0.iter()
    }
}

impl TryFrom<Vec<BlobEntry>> for Blobs {
    type Error = NoEntries;
    fn try_from(entries: Vec<BlobEntry>) -> Result<Self, NoEntries> {
        Self::new(entries)
    }
}

impl<'a> IntoIterator for &'a Blobs {
    type Item = &'a BlobEntry;
    type IntoIter = std::slice::Iter<'a, BlobEntry>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

impl<'de> Deserialize<'de> for Blobs {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(Vec::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// What started a run: a type its starter chose, and any payload.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trigger {
    /// Who or what asked, written `type`: `manual`, or `parent` for a child.
    #[serde(rename = "type")]
    pub kind: NonEmpty,
    /// What the starter handed over, `null` when that was nothing.
    pub payload: Value,
}

/// A module by its name and the version of its kinds.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModuleRef {
    /// What the module's kinds begin with, before their `:`.
    pub name: ModuleName,
    /// The version of those kinds, at least 1.
    #[serde(deserialize_with = "version")]
    pub version: u64,
}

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

/// One turn of the conversation with a model.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct Turn {
    /// Who speaks. A tool result is a `user` turn.
    pub role: Role,
    /// What the turn says, in order.
    pub content: Vec<ContentBlock>,
    /// The model that wrote an assistant's turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// When the turn was written: by the inference adapter for a reply, by the
    /// director otherwise.
    pub at: IsoTime,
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

/// What a part of the model's text rests on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct Citation {
    /// The passage cited, in the source's words.
    pub cited_text: String,
    /// The document the passage is from.
    #[serde(deserialize_with = "source")]
    pub source: CitationSource,
    /// Where in the document the passage is, when the provider says.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "location"
    )]
    pub location: Option<CitationLocation>,
    /// Which part of the reply rests on it, when the provider says.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "text_offset"
    )]
    pub text_offset: Option<Span>,
}

/// The document cited.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct CitationSource {
    /// The document's title, when the provider gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Where the document is, for one found on the web.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    /// The document among those of the request, for one sent with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_ref: Option<DocumentRef>,
}

/// A document of the request, by its place among them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentRef {
    /// Its place, as the provider gave it.
    pub index: JsNumber,
}

/// The part of the source cited, counted in `kind`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CitationLocation {
    /// What `start` and `end` count.
    pub kind: CitationKind,
    /// Where the part begins, as the provider gave it.
    pub start: JsNumber,
    /// Where the part ends, as the provider gave it.
    pub end: JsNumber,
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

/// The part of the model's text a citation is for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Span {
    /// Where the part begins, as the provider gave it.
    pub start: JsNumber,
    /// Where the part ends, as the provider gave it.
    pub end: JsNumber,
}

/// What code the provider ran for the model gave.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct CodeExecutionResult {
    /// The `id` of the `code_execution_request` it answers.
    pub request_id: String,
    /// How the run of the code ended.
    pub status: CodeStatus,
    /// What the code wrote to standard output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    /// What the code wrote to standard error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
    /// The exit code, when the provider gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub return_code: Option<JsNumber>,
    /// The provider's own word for how it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_outcome: Option<String>,
    /// Why the provider stopped the code, for one it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abort_reason: Option<String>,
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

/// A module's version: an integer of at least 1.
fn version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    std::num::NonZeroU64::deserialize(deserializer).map(std::num::NonZeroU64::get)
}

fn blocks<E: serde::de::Error>(key: &str, items: &[Value]) -> Result<Vec<ResultBlock>, E> {
    let read = |(i, item)| nested(&format!("{key}[{i}]"), item);
    items.iter().enumerate().map(read).collect()
}

// A block is read by its `type`, which loses the path of what is in it, so
// each key of a block that holds more than a leaf names itself.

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

/// A call the model made, or a director makes, of a tool.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolCall {
    /// What the call's result names it by.
    pub id: String,
    /// The tool called.
    pub name: String,
    /// What the tool is given, by its `input_schema`.
    pub arguments: Object,
}

/// A tool as the model is offered it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolDefinition {
    /// What a call names the tool by.
    pub name: String,
    /// What the model reads to choose the tool.
    pub description: String,
    /// A JSON Schema of a call's `arguments`.
    pub input_schema: Object,
}

/// What a tool call gave.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct ToolResult {
    /// The `id` of the call it is the result of.
    pub call_id: String,
    /// What the model reads.
    pub content: ResultContent,
    /// For the application, and never shown to the model.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub detail: Option<Value>,
    /// Whether the tool failed; it did not when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    /// Why a result with `is_error` failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ToolError>,
    /// Present when the call waits for an answer from outside: that answer
    /// becomes the result, and not this `content`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<Pending>,
}

/// Why a tool failed, in a form a director can branch on. It is made
/// [from](From) a [`Failure`], and a [`Failure`] is made from it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct ToolError {
    /// What a director branches on.
    pub code: String,
    /// What a person reads.
    pub message: String,
    /// Whether the call may be made again; unsaid when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    /// The wait asked for before the call is made again, from 0 to a day.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "retry_after"
    )]
    pub retry_after_ms: Option<JsNumber>,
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

/// The call waits for an answer from outside, which becomes its result.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct Pending {
    /// What the person answering is shown.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub request: Option<Value>,
}

/// A grant a call is made under.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantRef {
    /// The id of the access rule that allowed the call.
    #[serde(rename = "grantId")]
    pub grant_id: String,
}

/// The tokens a model spent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TokenUsage {
    /// Input tokens not read from the provider's cache.
    pub input: JsNumber,
    /// Every token generated, those of thinking among them.
    pub output: JsNumber,
    /// Input tokens read from the provider's cache.
    pub cache_read: JsNumber,
    /// Input tokens written to the provider's cache.
    pub cache_write: JsNumber,
    /// The share of `output` spent on thinking, 0 when the provider does not
    /// say.
    pub thinking: JsNumber,
}

impl std::ops::AddAssign for TokenUsage {
    fn add_assign(&mut self, other: Self) {
        *self = *self + other;
    }
}

impl std::iter::Sum for TokenUsage {
    fn sum<I: Iterator<Item = Self>>(rows: I) -> Self {
        rows.fold(Self::default(), std::ops::Add::add)
    }
}

impl std::ops::Add for TokenUsage {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self {
            input: self.input + other.input,
            output: self.output + other.output,
            cache_read: self.cache_read + other.cache_read,
            cache_write: self.cache_write + other.cache_write,
            thinking: self.thinking + other.thinking,
        }
    }
}

/// Which configured model source answers, by name: its credentials and its
/// endpoint are the adapter's and never in the log.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct InferenceSourceRef {
    /// The name the source was configured under.
    pub source_id: String,
    /// The model asked for; the source's own choice when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// What one source and model spent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct SourceUsage {
    /// The name the source was configured under.
    pub source_id: String,
    /// The model, when the usage was recorded with one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The sum over every inference of the source and model.
    pub usage: TokenUsage,
}

/// Adds what was spent to the row of its source and model.
pub(crate) fn add_usage(rows: &mut Vec<SourceUsage>, spent: SourceUsage) {
    let same =
        |row: &&mut SourceUsage| row.source_id == spent.source_id && row.model == spent.model;
    match rows.iter_mut().find(same) {
        Some(row) => row.usage += spent.usage,
        None => rows.push(spent),
    }
}

/// Why the model stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum StopReason {
    /// It finished.
    End,
    /// It hit the output limit.
    MaxTokens,
    /// It declined.
    Refusal,
    /// It wants the tool calls of its turn run.
    ToolUse,
}

/// What an inference is asked beyond its turns and tools.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct InferenceOptions {
    /// The most tokens the reply may hold, thinking included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<std::num::NonZeroU64>,
    /// The sampling temperature, at least 0: `Some(0.2.try_into()?)`, which
    /// refuses what is no finite number.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::number::non_negative"
    )]
    pub temperature: Option<JsNumber>,
    /// Whether the model thinks first; the adapter's default when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<Thinking>,
    /// How hard the model works, where the provider offers it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<Effort>,
    /// The instructions the model reads before the turns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
}

/// Whether the model thinks before it answers, and how much.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct Thinking {
    /// Whether the model thinks first.
    pub enabled: bool,
    /// The most tokens it may think for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_tokens: Option<std::num::NonZeroU64>,
}

/// How much the model is to work at an answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum Effort {
    /// The least work.
    Low,
    /// Between `low` and `high`.
    Medium,
    /// The most that every provider with an effort offers.
    High,
    /// The most this provider offers, which may be `high` again.
    Max,
}

/// What a person answered an approval gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    /// The call may run.
    Approved,
    /// The call is refused.
    Denied,
}

/// What answers a gate: `decision` an approval, `content` an answer gate.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
#[must_use = "a denial is an answer too: look at it, or say .approved()"]
pub struct GateAnswer {
    /// Whether the call may run, for an approval gate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<ApprovalDecision>,
    /// The call's or the step's result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<ResultContent>,
    /// Why they answered so, in their words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Who answered, as the node authenticated them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What they signed, a claim for a reader to check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigs: Option<Sigs>,
}

impl GateAnswer {
    /// Yes, to an approval gate.
    pub fn approved() -> Self {
        Self {
            decision: Some(ApprovalDecision::Approved),
            ..Self::default()
        }
    }

    /// No, to an approval gate, and why.
    pub fn denied(reason: impl Into<String>) -> Self {
        Self {
            decision: Some(ApprovalDecision::Denied),
            reason: Some(reason.into()),
            ..Self::default()
        }
    }

    /// What an answer gate waits for.
    pub fn content(content: impl Into<ResultContent>) -> Self {
        Self {
            content: Some(content.into()),
            ..Self::default()
        }
    }

    /// The answer as `principal`'s, who the caller has authenticated.
    pub fn by(self, principal: Principal) -> Self {
        Self {
            principal: Some(principal),
            ..self
        }
    }

    /// Whether it says yes.
    pub fn is_approved(&self) -> bool {
        self.decision == Some(ApprovalDecision::Approved)
    }

    /// What they said, as a `T`: the value, or the JSON in a text. An answer
    /// that says nothing beside its yes reads as `()`.
    ///
    /// # Errors
    ///
    /// `denied`, with their reason, for a denial, or `unexpected-output` for
    /// what is no `T`.
    pub fn read<T: DeserializeOwned>(&self) -> Result<T, Failure> {
        if self.decision == Some(ApprovalDecision::Denied) {
            return Err(self.denial());
        }
        let said = serde_json::json!(self.content);
        read_text("the answer", &said).map_err(|why| Failure::new(UNEXPECTED, why.to_string()))
    }

    /// The failure of whoever needed a yes and did not get it.
    pub(crate) fn denial(&self) -> Failure {
        let reason = self.reason.clone();
        Failure::new(DENIED, reason.unwrap_or_else(|| "a person said no".into()))
    }
}

/// A file in a message, by the descriptor of its bytes in the run's blobs.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    /// The file's name, as a person sees it.
    pub name: String,
    /// The blob that holds the bytes.
    pub blob: BlobName,
    /// What the bytes are, `application/pdf`.
    #[serde(rename = "mediaType")]
    pub media_type: MediaType,
    /// How many bytes there are.
    pub size: u64,
}

impl Attachment {
    /// A file of this name, whose bytes were attached:
    /// [`Run::attach`](crate::Run::attach) gives their source.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a source that is no blob: a message holds no URL
    /// and no file of a provider.
    pub fn new(name: impl Into<String>, source: MediaSource) -> Result<Self, Failure> {
        let MediaSource::Blob {
            blob,
            media_type,
            size,
        } = source
        else {
            let why = "a message attaches bytes of the run, not a URL or a provider's file";
            return Err(Failure::new("invalid-request", why));
        };
        let name = name.into();
        Ok(Self {
            name,
            blob,
            media_type,
            size,
        })
    }
}

/// A message to a run. A text is one `.into()` it, an empty one too; what else
/// it says is set on it:
///
/// ```
/// # use corbits_core::event::shapes::InboundMessage;
/// let mut message = InboundMessage::from("Book the room.");
/// message.from = Some("ada".into());
/// ```
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct InboundMessage {
    /// The messaging adapter's id for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<MessageId>,
    /// The sender, as the adapter names them: a claim, where an input's
    /// `principal` is who the node authenticated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The run that sent the message, set by the node alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_run_id: Option<Id>,
    /// Its recipients, where the adapter has them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Vec<String>>,
    /// Copied recipients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cc: Option<Vec<String>>,
    /// Where replies go when not to the sender.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    /// The subject line, for a medium that has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    /// The date the sender gave it, as the adapter carried it: any text, and
    /// not an [`IsoTime`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// Its text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Structured content, beside the text or in its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Object>,
    /// Attached files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    /// The message it answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<MessageId>,
    /// The thread it belongs to, oldest first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<MessageId>>,
    /// An id the sender set to tie it to a conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
}

/// A message of this text and nothing beside it.
impl From<String> for InboundMessage {
    fn from(text: String) -> Self {
        let content = Some(text);
        Self {
            content,
            ..Self::default()
        }
    }
}

impl From<&String> for InboundMessage {
    fn from(text: &String) -> Self {
        text.clone().into()
    }
}

impl From<&str> for InboundMessage {
    fn from(text: &str) -> Self {
        text.to_owned().into()
    }
}

impl From<std::borrow::Cow<'_, str>> for InboundMessage {
    fn from(text: std::borrow::Cow<'_, str>) -> Self {
        text.into_owned().into()
    }
}

/// One recipient or several.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Recipients {
    /// One recipient, written as a string.
    One(String),
    /// Any number, written as a list.
    Many(Vec<String>),
}

/// A message a run sends.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct OutboundMessage {
    /// Its recipients, as the messaging adapter addresses them.
    pub to: Recipients,
    /// Copied recipients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cc: Option<Recipients>,
    /// Where replies go when not to the sender.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    /// The subject line, for a medium that has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    /// Its text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Structured content, beside the text or in its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Object>,
    /// Attached files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    /// The message it answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<MessageId>,
    /// The thread it belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<MessageId>>,
    /// An id a reply will carry back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
}

/// What a message's sending gave.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SendReceipt {
    /// The id a reply names it by.
    pub message_id: MessageId,
    /// How far the message got.
    pub status: SendStatus,
}

/// Whether a message arrived or waits to be sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SendStatus {
    /// It arrived.
    Delivered,
    /// It waits to be sent.
    Queued,
}

/// The process or image a sidecar is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[non_exhaustive]
pub struct SidecarSpec {
    /// The program and its arguments, for an adapter that starts a process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
    /// The image, for an adapter that starts a container.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// The environment it starts with. The log keeps it, so a credential is
    /// sealed and delivered instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<std::collections::BTreeMap<String, String>>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_failure_asks_for_whole_milliseconds_and_a_day_at_most() {
        let asked = |wait| {
            let failure = Failure::new("busy", "later").with_retry_after(wait);
            let written = json!(failure);
            let read: Failure = serde_json::from_value(written.clone()).unwrap();
            assert_eq!(read, failure);
            written["retryAfterMs"].as_u64()
        };
        assert_eq!(asked(Duration::ZERO), Some(0));
        assert_eq!(asked(Duration::from_micros(1_001)), Some(2));
        assert_eq!(asked(Duration::from_secs(86_400)), Some(86_400_000));
        assert_eq!(asked(Duration::MAX), Some(86_400_000));
    }

    #[test]
    fn a_tools_error_is_its_failure_told_whole() {
        let busy = Failure::new("busy", "later")
            .with_retryable(true)
            .with_retry_after(Duration::from_secs(2));
        let error = ToolError::from(busy.clone().with_rule("run.done"));
        let written = json!({
            "code": "busy", "message": "later", "retryable": true, "retryAfterMs": 2_000
        });
        assert_eq!(json!(error), written);
        assert_eq!(Failure::from(&error), busy, "but for the rule");

        let unsaid = Failure { code: None, ..busy };
        assert_eq!(ToolError::from(unsaid).code, "tool-error");
    }

    #[test]
    fn a_failure_is_an_error() {
        let failure = Failure::new("not-found", "no tool x").with_retryable(false);
        assert_eq!(failure.retryable, Some(false));
        let error: Box<dyn std::error::Error> = failure.into();
        assert_eq!(error.to_string(), "not-found: no tool x");
    }

    #[test]
    fn sigs_are_made_and_read() {
        let text = |text: &str| NonEmpty::new(text).unwrap();
        let proof = Proof {
            key: text("k"),
            sig: text("s"),
        };
        let sigs = Sigs::new(vec![proof.clone(); MAX_SIGS]).unwrap();
        assert!((&sigs).into_iter().all(|sig| *sig == proof));
        assert!(Sigs::new(vec![]).is_err());
        assert!(Sigs::new(vec![proof; MAX_SIGS + 1]).is_err());
    }
}
