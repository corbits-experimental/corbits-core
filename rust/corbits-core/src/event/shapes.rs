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

mod carried;
mod content;
mod failure;
mod messages;
mod tools;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use super::number::JsNumber;
use super::text::{ModuleName, NonEmpty};

pub use carried::{BlobEntry, Blobs, NoEntries, Proof, Sigs, WrongSigCount, MAX_SIGS};
pub use content::{
    Citation, CitationKind, CitationLocation, CitationSource, CodeExecutionResult, CodeStatus,
    ContentBlock, DocumentRef, MediaSource, ResultBlock, ResultContent, Role, Span, Turn,
};
pub use failure::{Coded, Failure};
pub use messages::{
    ApprovalDecision, Attachment, GateAnswer, InboundMessage, OutboundMessage, Recipients,
    SendReceipt, SendStatus,
};
pub use tools::{ToolCall, ToolDefinition, ToolError, ToolResult};

/// A JSON object, the type of an open slot that must be one.
pub type Object = Map<String, Value>;

/// Reads an optional key that is present: for a slot typed `unknown`, a
/// `null` there is a value, apart from the key being absent.
pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// Shapes of the wire. Every one is cloned, compared, shown and goes both
/// ways over the wire, its keys in camel case.
///
/// A key is `pub name: Type`, or `opt name: Type` for one that may be absent:
/// a `pub name: Option<Type>` that is not written while it is `None`. After
/// `=> new` the shape has a `new` from its required keys, in their order. A
/// shape is closed, and refuses a key it does not declare, unless `open;`
/// begins the list: a view of a state, whose optional keys may not be left
/// out of an array either.
macro_rules! shapes {
    (open; $($shapes:tt)+) => {
        shapes! { @each [] [serde(skip_serializing_if = "Option::is_none")] $($shapes)+ }
    };
    (@each $closed:tt $opt:tt $(
        $(#[$meta:meta])* pub struct $name:ident $(=> $new:ident)? { $($keys:tt)* }
    )+) => {$(
        shapes! { @shape $closed $opt $(#[$meta])* $name { $($keys)* } }
        shapes! { @new [$($new)?] $name { $($keys)* } }
    )+};
    (@shape [$($closed:tt)*] [$absent:meta] $(#[$meta:meta])* $name:ident {$(
        $(#[$of_key:meta])*
        $(pub $key:ident)? $(opt $opt:ident)?: $type:ty,
    )*}) => {
        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[serde($($closed)* rename_all = "camelCase")]
        $(#[$meta])*
        pub struct $name {$(
            $(#[$of_key])*
            $(pub $key: $type,)?
            $(
                #[$absent]
                pub $opt: Option<$type>,
            )?
        )*}
    };
    (@new [] $($made:tt)+) => {};
    (@new [new] $name:ident {$(
        $(#[$of_key:meta])*
        $(pub $key:ident)? $(opt $opt:ident)?: $type:ty,
    )*}) => {
        impl $name {
            /// One of its required keys alone, every optional one absent.
            pub fn new($($($key: $type,)?)*) -> Self {
                Self { $($($key,)? $($opt: None,)?)* }
            }
        }
    };
    ($($shapes:tt)+) => { shapes! {
        @each [deny_unknown_fields,] [serde(default, skip_serializing_if = "Option::is_none")]
        $($shapes)+
    } };
}
pub(crate) use shapes;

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

shapes! {
    /// `{ ref }`: a value outside the event that carries it (§3.7).
    #[derive(Eq, Hash)]
    pub struct Ref {
        /// `text:<string>` or `json:<JSON>`. [`read_ref`](crate::refs::read_ref)
        /// reads it, and any other scheme is refused there and not here.
        #[serde(rename = "ref")]
        pub reference: String,
    }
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

shapes! {
    /// What started a run: a type its starter chose, and any payload.
    pub struct Trigger {
        /// Who or what asked, written `type`: `manual`, or `parent` for a child.
        #[serde(rename = "type")]
        pub kind: NonEmpty,
        /// What the starter handed over, `null` when that was nothing.
        pub payload: Value,
    }

    /// A module by its name and the version of its kinds.
    #[derive(Eq, Hash)]
    pub struct ModuleRef {
        /// What the module's kinds begin with, before their `:`.
        pub name: ModuleName,
        /// The version of those kinds, at least 1.
        #[serde(deserialize_with = "version")]
        pub version: u64,
    }
}

/// A module's version: an integer of at least 1.
fn version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    std::num::NonZeroU64::deserialize(deserializer).map(std::num::NonZeroU64::get)
}

// A block is read by its `type`, which loses the path of what is in it, so
// each key of a block that holds more than a leaf names itself.

shapes! {
    /// The call waits for an answer from outside, which becomes its result.
    #[derive(Default)]
    #[non_exhaustive]
    pub struct Pending {
        /// What the person answering is shown.
        #[serde(deserialize_with = "present")]
        opt request: Value,
    }

    /// A grant a call is made under.
    #[derive(Eq, Hash)]
    pub struct GrantRef {
        /// The id of the access rule that allowed the call.
        pub grant_id: String,
    }

    /// The tokens a model spent.
    #[derive(Copy, Default)]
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

shapes! {
    /// Which configured model source answers, by name: its credentials and its
    /// endpoint are the adapter's and never in the log.
    #[derive(Eq, Hash)]
    #[non_exhaustive]
    pub struct InferenceSourceRef => new {
        /// The name the source was configured under.
        pub source_id: String,
        /// The model asked for; the source's own choice when absent.
        opt model: String,
    }

    /// What one source and model spent.
    #[non_exhaustive]
    pub struct SourceUsage => new {
        /// The name the source was configured under.
        pub source_id: String,
        /// The model, when the usage was recorded with one.
        opt model: String,
        /// The sum over every inference of the source and model.
        pub usage: TokenUsage,
    }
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

shapes! {
    /// What an inference is asked beyond its turns and tools.
    #[derive(Default)]
    #[non_exhaustive]
    pub struct InferenceOptions {
        /// The most tokens the reply may hold, thinking included.
        opt max_tokens: std::num::NonZeroU64,
        /// The sampling temperature, at least 0: `Some(0.2.try_into()?)`, which
        /// refuses what is no finite number.
        #[serde(deserialize_with = "super::number::non_negative")]
        opt temperature: JsNumber,
        /// Whether the model thinks first; the adapter's default when absent.
        opt thinking: Thinking,
        /// How hard the model works, where the provider offers it.
        opt effort: Effort,
        /// The instructions the model reads before the turns.
        opt system_prompt: String,
    }

    /// Whether the model thinks before it answers, and how much.
    #[non_exhaustive]
    pub struct Thinking => new {
        /// Whether the model thinks first.
        pub enabled: bool,
        /// The most tokens it may think for.
        opt budget_tokens: std::num::NonZeroU64,
    }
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

shapes! {
    /// The process or image a sidecar is.
    #[derive(Default, Eq, Hash)]
    #[non_exhaustive]
    pub struct SidecarSpec {
        /// The program and its arguments, for an adapter that starts a process.
        opt command: Vec<String>,
        /// The image, for an adapter that starts a container.
        opt image: String,
        /// The environment it starts with. The log keeps it, so a credential is
        /// sealed and delivered instead.
        opt env: std::collections::BTreeMap<String, String>,
    }
}
