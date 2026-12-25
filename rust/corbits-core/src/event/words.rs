//! The words a person reads in the blocks of a turn and of a result.

use serde_json::Value;

use super::shapes::{ContentBlock, ResultBlock, ResultContent};
use super::text::is_javascript_space;
use crate::json::jcs;

/// What a person reads of a block, or `None` for one that is no text.
pub(crate) trait Words {
    fn words(&self) -> Option<&str>;
}

/// The refusals and safety blocks count, or a turn that declined would look
/// empty.
impl Words for ContentBlock {
    fn words(&self) -> Option<&str> {
        match self {
            ContentBlock::Text { text, .. } => Some(text),
            ContentBlock::Refusal { reason } => Some(reason),
            ContentBlock::SafetyRating { block_reason } => Some(block_reason),
            _ => None,
        }
    }
}

impl Words for ResultBlock {
    fn words(&self) -> Option<&str> {
        match self {
            ResultBlock::Text { text, .. } => Some(text),
            _ => None,
        }
    }
}

pub(crate) fn joined(blocks: &[impl Words]) -> String {
    let words: Vec<&str> = blocks.iter().filter_map(Words::words).collect();
    let words = words.join("\n");
    words.trim_matches(is_javascript_space).to_string()
}

/// The words a person reads in a turn's blocks, a line each: its text, and
/// why it was refused or blocked.
pub fn blocks_text(blocks: &[ContentBlock]) -> String {
    joined(blocks)
}

/// The words a person reads in what a call resulted in: a string as it is,
/// the text of blocks, a structured result as its canonical JSON.
pub fn result_text(content: &ResultContent) -> String {
    match content {
        ResultContent::Text(text) => text.clone(),
        ResultContent::Blocks(blocks) => joined(blocks),
        ResultContent::Structured(fields) => jcs(&Value::Object(fields.clone())),
    }
}
