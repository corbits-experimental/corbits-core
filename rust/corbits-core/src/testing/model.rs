//! Models that answer from a script.

use std::collections::VecDeque;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;

use crate::event::port::InferenceOutput;
use crate::event::shapes::{ContentBlock, Object, StopReason, TokenUsage, Turn};
use crate::event::{Failure, IsoTime};
use crate::locks::lock;
use crate::ports::driven::{Inference, InferenceInput, PortContext};
use crate::time::iso_ms;

/// One reply of a [`Scripted`] model: [`say`], [`call_tool`] or a
/// [`Failure`].
#[derive(Clone, Debug)]
pub struct Reply {
    said: Result<Vec<ContentBlock>, Failure>,
    usage: TokenUsage,
}

/// The model says this.
pub fn say(text: impl Into<String>) -> Reply {
    Reply::of(Ok(vec![ContentBlock::text(text)]))
}

/// The model calls a tool, with `()` for one that takes nothing.
///
/// # Panics
///
/// When `arguments` are no JSON object, which is all a model can send.
#[track_caller]
pub fn call_tool(name: impl Into<String>, arguments: impl Serialize) -> Reply {
    let arguments = match serde_json::to_value(arguments) {
        Ok(Value::Object(arguments)) => arguments,
        Ok(Value::Null) => Object::new(),
        _ => panic!("a tool is called with a JSON object"),
    };
    Reply::of(Ok(vec![ContentBlock::ToolCall {
        id: String::new(),
        name: name.into(),
        arguments,
        signature: None,
    }]))
}

impl Reply {
    fn of(said: Result<Vec<ContentBlock>, Failure>) -> Self {
        let usage = TokenUsage::default();
        Self { said, usage }
    }

    /// Both in one turn, as a model that calls several tools at once.
    #[must_use]
    pub fn and(self, other: Self) -> Self {
        let said = match (self.said, other.said) {
            (Ok(mut said), Ok(more)) => {
                said.extend(more);
                Ok(said)
            }
            (Err(failure), _) | (_, Err(failure)) => Err(failure),
        };
        let usage = self.usage + other.usage;
        Self { said, usage }
    }

    /// The same, for this many tokens read and written: a reply costs none
    /// otherwise, and one that is a failure never does.
    #[must_use]
    pub fn costing(mut self, input: u32, output: u32) -> Self {
        (self.usage.input, self.usage.output) = (input.into(), output.into());
        self
    }

    pub(super) fn output(self, nth: usize, at: IsoTime) -> Result<InferenceOutput, Failure> {
        let mut blocks = self.said?;
        let mut stop = StopReason::End;
        for (i, block) in blocks.iter_mut().enumerate() {
            if let ContentBlock::ToolCall { id, .. } = block {
                *id = format!("call-{nth}-{i}");
                stop = StopReason::ToolUse;
            }
        }
        let turn = Turn {
            content: blocks,
            ..Turn::assistant("", at)
        };
        Ok(InferenceOutput::new(turn, self.usage, stop))
    }
}

impl From<&str> for Reply {
    fn from(text: &str) -> Self {
        say(text)
    }
}

impl From<String> for Reply {
    fn from(text: String) -> Self {
        say(text)
    }
}

impl From<Failure> for Reply {
    fn from(failure: Failure) -> Self {
        Self::of(Err(failure))
    }
}

/// A model that gives the replies it was made with, in order, whatever it is
/// asked.
#[derive(Debug, Default)]
pub struct Scripted {
    replies: Mutex<VecDeque<Reply>>,
    asked: Mutex<Vec<InferenceInput>>,
}

impl Scripted {
    /// A model with these replies. Asked again after the last, it fails.
    pub fn new<R: Into<Reply>>(replies: impl IntoIterator<Item = R>) -> Self {
        Self {
            replies: Mutex::new(replies.into_iter().map(Into::into).collect()),
            asked: Mutex::default(),
        }
    }

    /// What it was asked so far. Give the runtime an `Arc` of it to keep one.
    pub fn asked(&self) -> Vec<InferenceInput> {
        let asked = lock(&self.asked);
        asked.clone()
    }
}

#[async_trait::async_trait]
impl Inference for Scripted {
    async fn complete(
        &self,
        input: InferenceInput,
        _: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let nth = {
            let mut asked = lock(&self.asked);
            asked.push(input.clone());
            asked.len()
        };
        let mut replies = lock(&self.replies);
        let reply = replies.pop_front().ok_or_else(|| {
            let had = nth - 1;
            Failure::new(
                "script-ended",
                format!("the script had {had} replies, and the model is asked again"),
            )
        })?;
        let at = input
            .turns
            .last()
            .map_or_else(|| iso_ms(0), |t| t.at.clone());
        reply.output(nth, at)
    }
}

type Answers = dyn Fn(&str, &str) -> Reply + Send + Sync;

/// A model that answers by what it is asked, for agents that are at work at
/// once: a [`Scripted`] one answers whoever asks first.
///
/// ```
/// use corbits_core::testing::{say, ScriptedBy};
///
/// let model = ScriptedBy::new(|system, said| match system {
///     "Plan the research." => say(r#"["history", "today"]"#),
///     _ => say(format!("Notes on {said}.")),
/// });
/// ```
pub struct ScriptedBy {
    answers: Box<Answers>,
    asked: std::sync::atomic::AtomicUsize,
}

impl std::fmt::Debug for ScriptedBy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ScriptedBy")
    }
}

impl ScriptedBy {
    /// Answers by the system prompt and the text of the last turn.
    pub fn new(answers: impl Fn(&str, &str) -> Reply + Send + Sync + 'static) -> Self {
        Self {
            answers: Box::new(answers),
            asked: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

#[async_trait::async_trait]
impl Inference for ScriptedBy {
    async fn complete(
        &self,
        input: InferenceInput,
        _: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let system = input.options.and_then(|options| options.system_prompt);
        let last = input.turns.last();
        let said = last.map(Turn::text).unwrap_or_default();
        let nth = (self.asked).fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let at = last.map_or_else(|| iso_ms(0), |turn| turn.at.clone());
        (self.answers)(&system.unwrap_or_default(), &said).output(nth, at)
    }
}
