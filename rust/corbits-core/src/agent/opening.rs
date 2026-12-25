//! What an agent begins with, and how the model is shown a message.

use serde_json::Value;

use crate::event::shapes::{
    Attachment, ContentBlock, InboundMessage, MediaSource, ResultBlock, ResultContent, Turn,
};
use crate::json::stringify;
use crate::values::read;

/// The turns a run opens on: those said before it, and what its input says.
type Opening = (Vec<Turn>, Option<Vec<ContentBlock>>);

/// Reads the input of a run. An object with a key of the message-like form is
/// that form alone, so no value loses a field to a key's name.
pub(super) fn opening(input: Result<Value, String>) -> Result<Opening, String> {
    let input = input?;
    let fields = match &input {
        Value::Object(fields) => fields,
        other => {
            let said = blocks(other).unwrap_or_else(|| words(other));
            return Ok((Vec::new(), Some(said)));
        }
    };
    let (content, before) = (fields.get("content"), fields.get("conversation"));
    if content.is_none() && before.is_none() {
        return Ok((Vec::new(), Some(words(&input))));
    }
    let mut keys = fields.keys();
    if let Some(other) = keys.find(|key| !["content", "conversation"].contains(&key.as_str())) {
        return Err(format!(
            "{other} beside content or conversation; send {{ content, conversation? }} alone, \
             or the object under another key"
        ));
    }
    let content = content.map(|content| {
        blocks(content).ok_or("content must be text or a list of text and media blocks")
    });
    let content = content.transpose()?;
    let before: Vec<Turn> = match before {
        Some(turns) => read("conversation", turns).map_err(|why| why.to_string())?,
        None => Vec::new(),
    };
    match unpaired(&before) {
        Some(why) => Err(format!("conversation: {why}")),
        None => Ok((before, content)),
    }
}

/// Text, or a list of text and media blocks, which is not empty.
fn blocks(value: &Value) -> Option<Vec<ContentBlock>> {
    match read("content", value).ok()? {
        ResultContent::Text(text) => Some(vec![ContentBlock::text(text)]),
        ResultContent::Blocks(blocks) if !blocks.is_empty() => {
            Some(blocks.into_iter().map(block).collect())
        }
        _ => None,
    }
}

fn words(value: &Value) -> Vec<ContentBlock> {
    vec![ContentBlock::text(stringify(value))]
}

fn block(block: ResultBlock) -> ContentBlock {
    match block {
        ResultBlock::Text { text, signature } => ContentBlock::Text { text, signature },
        ResultBlock::Image { source, signature } => ContentBlock::Image { source, signature },
        ResultBlock::Audio { source } => ContentBlock::Audio { source },
        ResultBlock::Video { source } => ContentBlock::Video { source },
        ResultBlock::Document {
            source,
            title,
            context,
        } => ContentBlock::Document {
            source,
            title,
            context,
        },
    }
}

/// What breaks the pairs of calls and results in `turns`: a provider refuses
/// either without the other, and an open call would be taken for the run's.
fn unpaired(turns: &[Turn]) -> Option<String> {
    let mut called: Vec<&str> = Vec::new();
    for turn in turns {
        for block in &turn.content {
            if let ContentBlock::ToolResult { call_id, .. } = block {
                let Some(at) = called.iter().position(|id| id == call_id) else {
                    return Some(format!("the result for {call_id} follows no call of it"));
                };
                called.remove(at);
            }
        }
        for block in &turn.content {
            match block {
                ContentBlock::ToolCall { id, .. } if !called.contains(&id.as_str()) => {
                    called.push(id);
                }
                _ => {}
            }
        }
    }
    let open = called.first()?;
    Some(format!("the call {open} has no result"))
}

/// A message as the model reads it: who and what about, when it says, then
/// what it says, or its payload as JSON, then the names of its files. An
/// image or a PDF is shown as itself too.
pub(super) fn shown(message: &InboundMessage) -> Vec<ContentBlock> {
    let from = message.from.iter().map(|from| format!("From: {from}"));
    let subject = message.subject.iter().map(|s| format!("Subject: {s}"));
    let header: Vec<String> = from.chain(subject).collect();
    let attached = message.attachments.as_deref().unwrap_or_default();
    let files = attached.iter();
    let files: Vec<String> = files
        .map(|file| format!("{} ({})", file.name, file.media_type))
        .collect();
    let body = match (&message.content, &message.payload) {
        (Some(content), _) => content.clone(),
        (None, None) if !files.is_empty() => String::new(),
        (None, payload) => stringify(&Value::Object(payload.clone().unwrap_or_default())),
    };
    let alone = header.is_empty() && files.is_empty();
    let parts = [
        (!header.is_empty()).then(|| header.join("\n")),
        (alone || !body.is_empty()).then_some(body),
        (!files.is_empty()).then(|| format!("Attachments: {}", files.join(", "))),
    ];
    let text = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
    let text = ContentBlock::text(text);
    std::iter::once(text)
        .chain(attached.iter().filter_map(media))
        .collect()
}

/// A file a model reads as it is.
fn media(file: &Attachment) -> Option<ContentBlock> {
    let source = MediaSource::Blob {
        blob: file.blob.clone(),
        media_type: file.media_type.clone(),
        size: file.size,
    };
    if file.media_type.starts_with("image/") {
        let signature = None;
        return Some(ContentBlock::Image { source, signature });
    }
    (*file.media_type == *"application/pdf").then(|| ContentBlock::Document {
        source,
        title: Some(file.name.clone()),
        context: None,
    })
}
