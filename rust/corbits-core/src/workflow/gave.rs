//! What a step is given of an answer, or how that fails it.

use serde_json::{json, Value};

use crate::event::input::{ChildEndedInput, ChildStatus};
use crate::event::port::InferenceOutput;
use crate::event::shapes::{ContentBlock, ResultContent, ToolResult};
use crate::event::{Answer, Failure, Outcome, PortResult, Recorded};
use crate::readers::{blocks_text, result_text};
use crate::refs::ref_value;

/// What a step gave, or how it failed.
pub(super) type Gave = Result<Value, Failure>;

/// What a step is given of what a port or a module answered.
pub(super) fn answer_gave(outcome: &Outcome) -> Option<Gave> {
    Some(match &outcome.answer {
        Answer::Module { result, .. } => result.as_ref().map(Value::clone).map_err(Clone::clone),
        Answer::Kernel(answer) => match answer.result() {
            PortResult::Ok(Recorded::ToolsRun(output)) => tool_gave(&output.result),
            PortResult::Ok(Recorded::InferenceComplete(output)) => reply_of(output),
            PortResult::Ok(_) => return None,
            PortResult::Err(why) => Err(why.clone()),
        },
    })
}

/// What a model said, or its own refusal.
fn reply_of(output: &InferenceOutput) -> Gave {
    let blocks = &output.turn.content;
    let text = blocks_text(blocks);
    let is_declined = blocks.iter().any(|block| {
        matches!(
            block,
            ContentBlock::Refusal { .. } | ContentBlock::SafetyRating { .. }
        )
    });
    if is_declined {
        return Err(Failure::new("refused", text));
    }
    Ok(text.into())
}

fn tool_gave(result: &ToolResult) -> Gave {
    if let Some(error) = &result.error {
        return Err(error.into());
    }
    if result.is_error == Some(true) {
        return Err(Failure::new("tool-error", result_text(&result.content)));
    }
    if result.pending.is_some() {
        let why = "a workflow asks a person at a gate, not through a tool";
        return Err(Failure::new("pending", why));
    }
    Ok(match &result.content {
        ResultContent::Text(text) => Value::String(text.clone()),
        ResultContent::Structured(object) => Value::Object(object.clone()),
        blocks @ ResultContent::Blocks(_) => json!(blocks),
    })
}

pub(super) fn child_gave(ended: &ChildEndedInput) -> Gave {
    let end = &ended.end;
    if end.status == ChildStatus::Completed {
        return Ok(end.output.as_ref().map(ref_value).unwrap_or_default());
    }
    Err(end.error.clone().unwrap_or_else(|| {
        let how = match end.status {
            ChildStatus::Cancelled => "cancelled",
            _ => "failed",
        };
        Failure::new(&format!("child-{how}"), format!("the child {how}"))
    }))
}
