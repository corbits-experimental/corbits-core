//! Readers: what a person or a caller looks at, read off a run's state or
//! events without decoding blocks by hand.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use crate::child::parent_of;
use crate::event::decision::Decision;
use crate::event::shapes::{ContentBlock, GateAnswer, ResultBlock, Role, SourceUsage, TokenUsage};
use crate::event::{Event, Id, Input, IsoTime, Payload};
use crate::state::{ChildView, GateView, RunState};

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

/// The words a person reads in `value`, a turn, its blocks or a result's
/// content: text, and the refusals and safety blocks that otherwise leave a
/// turn that declined looking empty. A structured result is its JSON.
pub fn text_of(value: &Value) -> String {
    if let Value::String(text) = value {
        return text.clone();
    }
    let turn = value.get("role").and(value.get("content"));
    let Some(blocks) = turn.unwrap_or(value).as_array() else {
        return value.to_string();
    };
    let words = blocks.iter().filter_map(|block| {
        let key = match block["type"].as_str()? {
            "text" => "text",
            "refusal" => "reason",
            "safety_rating" => "blockReason",
            _ => return None,
        };
        block[key].as_str()
    });
    words.collect::<Vec<_>>().join("\n").trim().to_string()
}

/// The text of the latest assistant turn.
pub fn last_reply(state: &RunState) -> Option<String> {
    let mut turns = state.conversation.iter().rev();
    turns
        .find(|entry| entry.turn.role == Role::Assistant)
        .map(|entry| text_of(&crate::json::to_json(&entry.turn)))
}

/// One tool call's result as the model read it, with the name of the tool.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultView<'a> {
    pub call_id: &'a str,
    pub name: &'a str,
    pub is_error: bool,
    pub text: String,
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
                text: text_of(&crate::json::to_json(content)),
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
    pub gate: GateView,
    pub answer: GateAnswer,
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
        let same =
            |row: &&mut SourceUsage| row.source_id == spent.source_id && row.model == spent.model;
        match rows.iter_mut().find(same) {
            Some(row) => row.usage = row.usage + spent.usage,
            None => rows.push(spent.clone()),
        }
    }
    rows
}

/// Every token the run spent, all sources and models summed.
pub fn total_usage(state: &RunState) -> TokenUsage {
    let rows = state.usage.by_source.iter();
    rows.fold(TokenUsage::default(), |sum, row| sum + row.usage)
}

/// A gate open in some run of a tree, with the run it is on.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenGate {
    #[serde(flatten)]
    pub gate: GateView,
    pub run_id: Id,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_run_id: Option<String>,
    pub director_ref: String,
}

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
        let parent = parent_of(state).map(|link| link.parent_run_id.to_string());
        found.extend(state.gates.iter().map(|gate| OpenGate {
            gate: gate.clone(),
            run_id: run_id.clone(),
            parent_run_id: parent.clone(),
            director_ref: director_ref.clone(),
        }));
    }
    found
}
