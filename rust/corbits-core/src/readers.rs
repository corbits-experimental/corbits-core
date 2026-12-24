//! Readers: what a person or a caller looks at, read off a run's state or
//! events without decoding blocks by hand.

use std::collections::HashMap;
use std::ops::Deref;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::event::decision::{Decision, GateOpened};
use crate::event::shapes::{
    ContentBlock, GateAnswer, ResultBlock, ResultContent, Role, SourceUsage, TokenUsage,
};
use crate::event::text::is_javascript_space;
use crate::event::{Event, Id, Input, IsoTime, Name, Payload};
use crate::json::jcs;
use crate::state::{add_usage, ChildView, GateView, RunState};

/// The children in the order they were spawned: the view is keyed, and its
/// keys carry no order.
pub fn spawn_order(state: &RunState) -> Vec<&ChildView> {
    let mut children: Vec<&ChildView> = state.children.values().collect();
    children.sort_by_key(|child| child.spawned_seq);
    children
}

/// The children whose own state a node looks up: those not seen to end.
pub fn children_to_look_up(state: &RunState) -> Vec<&Id> {
    if state.status.run_id.is_none() {
        return Vec::new();
    }
    let children = spawn_order(state).into_iter();
    children
        .filter(|child| child.status.is_none())
        .map(|child| &child.child_run_id)
        .collect()
}

/// What a person reads of a block, or `None` for one that is no text.
trait Words {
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

fn joined(blocks: &[impl Words]) -> String {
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

/// The text of the latest assistant turn, or `None` before the first.
pub fn last_reply(state: &RunState) -> Option<String> {
    let mut turns = state.conversation.iter().rev();
    turns
        .find(|entry| entry.turn.role == Role::Assistant)
        .map(|entry| blocks_text(&entry.turn.content))
}

/// One tool call's result as the model read it, with the name of the tool.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultView<'a> {
    /// The id of the call it answers.
    pub call_id: &'a str,
    /// The tool the call named, empty when the conversation holds no such
    /// call.
    pub name: &'a str,
    /// Whether the block says so: `false` when it says nothing.
    pub is_error: bool,
    /// The text of `content`, a line for each block that has any.
    pub text: String,
    /// The blocks as they are, media among them.
    pub content: &'a [ResultBlock],
}

/// Every tool result in the conversation, in order.
pub fn tool_results(state: &RunState) -> Vec<ToolResultView<'_>> {
    let mut names: HashMap<&str, &str> = HashMap::new();
    let mut found = Vec::new();
    for block in state.conversation.iter().flat_map(|e| &e.turn.content) {
        match block {
            ContentBlock::ToolCall { id, name, .. } => {
                names.insert(id, name);
            }
            ContentBlock::ToolResult {
                call_id,
                content,
                is_error,
                ..
            } => found.push(ToolResultView {
                call_id,
                name: names.get(call_id.as_str()).copied().unwrap_or_default(),
                is_error: *is_error == Some(true),
                text: joined(content),
                content,
            }),
            _ => {}
        }
    }
    found
}

/// One answered gate: what was asked, the answer without its `sigs`, whose
/// presence proves nothing, and when it was appended.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredGate {
    /// The gate as it was opened, whether or not it is open still.
    pub gate: GateView,
    /// What was answered, `principal` saying who did when the node knew.
    pub answer: GateAnswer,
    /// The `at` of the `input.answer` event.
    pub answered_at: IsoTime,
}

/// Every gate answered in a log, in order: the `gates` view drops a gate
/// once it clears.
pub fn answers(events: &[Event]) -> Vec<AnsweredGate> {
    let mut opened: HashMap<&Id, GateView> = HashMap::new();
    let mut found = Vec::new();
    for event in events {
        match &event.payload {
            Payload::Decision(Decision::GateOpened(gate)) => {
                let view = GateView {
                    gate: gate.clone(),
                    opened_at: event.at.clone(),
                };
                opened.insert(&gate.gate_id, view);
            }
            Payload::Input(Input::Answer(input)) => {
                if let Some(gate) = opened.get(&input.gate_id) {
                    found.push(AnsweredGate {
                        gate: gate.clone(),
                        answer: GateAnswer {
                            sigs: None,
                            ..input.answer.clone()
                        },
                        answered_at: event.at.clone(),
                    });
                }
            }
            _ => {}
        }
    }
    found
}

/// What the run and its ended children spent, per source and model: its own
/// rows, then what each ended child reported of its tree.
pub fn tree_usage(state: &RunState) -> Vec<SourceUsage> {
    let mut rows = state.usage.by_source.clone();
    let children = spawn_order(state).into_iter();
    for spent in children.filter_map(|child| child.usage.as_ref()).flatten() {
        add_usage(&mut rows, spent.clone());
    }
    rows
}

/// Every token the run spent, all sources and models summed.
pub fn total_usage(state: &RunState) -> TokenUsage {
    let rows = state.usage.by_source.iter();
    rows.fold(TokenUsage::default(), |sum, row| sum + row.usage)
}

/// A gate open in some run of a tree, with the run it is on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct OpenGate {
    /// What is asked, and since when.
    #[serde(flatten)]
    pub gate: GateView,
    /// The run to send the answer to.
    pub run_id: Id,
    /// The run that spawned it, or `None` for one no parent started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_run_id: Option<Id>,
    /// The director of the run that asks.
    pub director_ref: Name,
}

/// What the gate asks, `gate.call` for `gate.gate.gate.call`.
impl Deref for OpenGate {
    type Target = GateOpened;

    fn deref(&self) -> &Self::Target {
        &self.gate.gate
    }
}

/// The gates open in the runs of `states` that have not ended.
pub fn open_gates<'a>(states: impl IntoIterator<Item = &'a RunState>) -> Vec<OpenGate> {
    let mut found = Vec::new();
    for state in states {
        let (Some(run_id), Some(director_ref)) = (&state.status.run_id, &state.status.director_ref)
        else {
            continue;
        };
        if state.is_terminal() {
            continue;
        }
        let parent = state.parent_run_id();
        found.extend(state.gates.iter().map(|gate| OpenGate {
            gate: gate.clone(),
            run_id: run_id.clone(),
            parent_run_id: parent.clone(),
            director_ref: director_ref.clone(),
        }));
    }
    found
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_structured_result_reads_as_its_canonical_json() {
        let content = json!({ "units": 2.0, "9": 1e-7, "10": 1 });
        let content: ResultContent = serde_json::from_value(content).unwrap();
        assert_eq!(result_text(&content), r#"{"10":1,"9":1e-7,"units":2}"#);
    }

    #[test]
    fn trims_what_javascript_calls_white_space() {
        let text = "\u{feff} hello\u{85}\u{a0}";
        let blocks = json!([{ "type": "text", "text": text }]);
        let blocks: Vec<ContentBlock> = serde_json::from_value(blocks).unwrap();
        assert_eq!(blocks_text(&blocks), "hello\u{85}");
    }
}
