//! What people say to a run, and what it says to them.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::carried::Sigs;
use super::content::{MediaSource, ResultContent};
use super::failure::Failure;
use super::shapes;
use super::Object;
use crate::event::text::{BlobName, Id, MediaType, MessageId, Principal};
use crate::values::{read_text, DENIED, UNEXPECTED};

/// What a person answered an approval gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    /// The call may run.
    Approved,
    /// The call is refused.
    Denied,
}

shapes! {
    /// What answers a gate: `decision` an approval, `content` an answer gate.
    #[derive(Default)]
    #[non_exhaustive]
    #[must_use = "a denial is an answer too: look at it, or say .approved()"]
    pub struct GateAnswer {
        /// Whether the call may run, for an approval gate.
        opt decision: ApprovalDecision,
        /// The call's or the step's result.
        opt content: ResultContent,
        /// Why they answered so, in their words.
        opt reason: String,
        /// Who answered, as the node authenticated them.
        opt principal: Principal,
        /// What they signed, a claim for a reader to check.
        opt sigs: Sigs,
    }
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

shapes! {
    /// A file in a message, by the descriptor of its bytes in the run's blobs.
    #[derive(Eq, Hash)]
    pub struct Attachment {
        /// The file's name, as a person sees it.
        pub name: String,
        /// The blob that holds the bytes.
        pub blob: BlobName,
        /// What the bytes are, `application/pdf`.
        pub media_type: MediaType,
        /// How many bytes there are.
        pub size: u64,
    }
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

shapes! {
    /// A message to a run. A text is one `.into()` it, an empty one too; what else
    /// it says is set on it:
    ///
    /// ```
    /// # use corbits_core::event::shapes::InboundMessage;
    /// let mut message = InboundMessage::from("Book the room.");
    /// message.from = Some("ada".into());
    /// ```
    #[derive(Default)]
    #[non_exhaustive]
    pub struct InboundMessage {
        /// The messaging adapter's id for it.
        opt message_id: MessageId,
        /// The sender, as the adapter names them: a claim, where an input's
        /// `principal` is who the node authenticated.
        opt from: String,
        /// The run that sent the message, set by the node alone.
        opt from_run_id: Id,
        /// Its recipients, where the adapter has them.
        opt to: Vec<String>,
        /// Copied recipients.
        opt cc: Vec<String>,
        /// Where replies go when not to the sender.
        opt reply_to: String,
        /// The subject line, for a medium that has one.
        opt subject: String,
        /// The date the sender gave it, as the adapter carried it: any text, and
        /// not an [`IsoTime`](crate::event::IsoTime).
        opt date: String,
        /// Its text.
        opt content: String,
        /// Structured content, beside the text or in its place.
        opt payload: Object,
        /// Attached files.
        opt attachments: Vec<Attachment>,
        /// The message it answers.
        opt in_reply_to: MessageId,
        /// The thread it belongs to, oldest first.
        opt references: Vec<MessageId>,
        /// An id the sender set to tie it to a conversation.
        opt correlation_id: String,
    }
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

shapes! {
    /// A message a run sends.
    #[non_exhaustive]
    pub struct OutboundMessage => new {
        /// Its recipients, as the messaging adapter addresses them.
        pub to: Recipients,
        /// Copied recipients.
        opt cc: Recipients,
        /// Where replies go when not to the sender.
        opt reply_to: String,
        /// The subject line, for a medium that has one.
        opt subject: String,
        /// Its text.
        opt content: String,
        /// Structured content, beside the text or in its place.
        opt payload: Object,
        /// Attached files.
        opt attachments: Vec<Attachment>,
        /// The message it answers.
        opt in_reply_to: MessageId,
        /// The thread it belongs to.
        opt references: Vec<MessageId>,
        /// An id a reply will carry back.
        opt correlation_id: String,
    }

    /// What a message's sending gave.
    #[derive(Eq, Hash)]
    pub struct SendReceipt {
        /// The id a reply names it by.
        pub message_id: MessageId,
        /// How far the message got.
        pub status: SendStatus,
    }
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
