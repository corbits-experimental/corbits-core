//! A hand-written director and the scripted ports it runs on: it asks a
//! model, the model asks for a tool, and the run completes with the model's
//! reply. No real model is called.

use std::time::SystemTime;

use async_trait::async_trait;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Map, Value};

use corbits_core::director::{Cause, Command, Director, DirectorError};
use corbits_core::event::decision::TurnAppended;
use corbits_core::event::port::{
    InferenceIssued, InferenceOutput, ToolOutput, ToolsListOutput, ToolsRunInput,
};
use corbits_core::event::shapes::{
    ContentBlock, InferenceSourceRef, Ref, ResultBlock, ResultContent, Role, StopReason,
    TokenUsage, ToolDefinition, ToolResult, Turn,
};
use corbits_core::event::{
    Answer, Call, Decision, Event, Failure, Input, IsoTime, Issued, Op, Payload, PortResult,
    Recorded,
};
use corbits_core::ports::driven::{DrivenPort, InferenceInput, PortContext};
use corbits_core::state::RunState;
use corbits_core::time::iso;

/// The director: one conversation, the `echo` tool, and a reply.
pub struct Agent;

impl Director for Agent {
    fn director_ref(&self) -> &'static str {
        "demo/agent"
    }

    fn hash(&self) -> &'static str {
        "demo-agent-1"
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        match cause {
            Cause::Started { at } => {
                let text = (state.status.trigger.as_ref())
                    .and_then(|trigger| trigger.payload.get("text")?.as_str())
                    .ok_or("the trigger has no text")?;
                Ok(ask(
                    state,
                    Some(user_turn(vec![text_block(text)], at.clone())),
                ))
            }
            Cause::Input { event } => Ok(match &event.payload {
                Payload::Input(Input::Message(message)) => {
                    let text = message.message.content.clone().unwrap_or_default();
                    let turn = user_turn(vec![text_block(&text)], event.at.clone());
                    if state.in_flight.is_empty() {
                        ask(state, Some(turn))
                    } else {
                        // The model is asked again once the call is
                        // answered: two answers at once would race.
                        vec![append(turn)]
                    }
                }
                _ => Vec::new(),
            }),
            Cause::Outcome { event, intent } => Ok(answered(state, event, intent)),
        }
    }
}

fn answered(state: &RunState, event: &Event, intent: &Event) -> Vec<Command> {
    let Payload::Outcome(outcome) = &event.payload else {
        return Vec::new();
    };
    let Answer::Kernel(answer) = &outcome.answer else {
        return Vec::new();
    };
    match answer.result() {
        PortResult::Ok(Recorded::InferenceComplete(output)) => replied(
            state,
            output,
            state.conversation.len() as u64 > shown(intent),
        ),
        PortResult::Ok(Recorded::ToolsRun(output)) => {
            let turn = user_turn(vec![result_block(&output.result)], event.at.clone());
            let tools_running = state.in_flight.iter().any(|intent| {
                matches!(&intent.payload,
                Payload::Intent(i) if matches!(i.call, Call::Kernel(Issued::ToolsRun(_))))
            });
            if tools_running {
                vec![append(turn)]
            } else {
                ask(state, Some(turn))
            }
        }
        PortResult::Err(failure)
            if failure.code() == Some("interrupted") && answer.op() == Op::InferenceComplete =>
        {
            ask(state, None)
        }
        PortResult::Err(failure) => vec![Command::Fail {
            error: failure.clone(),
        }],
        PortResult::Ok(_) => Vec::new(),
    }
}

/// How many turns of the conversation the model was asked with.
fn shown(intent: &Event) -> u64 {
    match &intent.payload {
        Payload::Intent(intent) => match &intent.call {
            Call::Kernel(Issued::InferenceComplete(asked)) => {
                asked.conversation.unwrap_or_default()
            }
            _ => 0,
        },
        _ => 0,
    }
}

/// The model's turn joins the conversation; a tool call is run, a reply
/// completes the run, unless the model `missed` a message that came while it
/// was answering.
fn replied(state: &RunState, output: &InferenceOutput, missed: bool) -> Vec<Command> {
    let mut commands = vec![append(output.turn.clone())];
    let calls: Vec<_> = (output.turn.content.iter())
        .filter_map(|block| match block {
            ContentBlock::ToolCall {
                id,
                name,
                arguments,
                ..
            } => Some(corbits_core::event::shapes::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
            }),
            _ => None,
        })
        .collect();
    if calls.is_empty() && missed {
        return ask(state, Some(output.turn.clone()));
    }
    if calls.is_empty() {
        let text: String = (output.turn.content.iter())
            .filter_map(|block| match block {
                ContentBlock::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        commands.push(Command::Complete {
            output: Some(Ref::text(&text)),
        });
    }
    for call in calls {
        commands.push(Command::Issue {
            input: Issued::ToolsRun(ToolsRunInput {
                call,
                grants: Vec::new(),
            }),
            intent_id: None,
        });
    }
    commands
}

fn append(turn: Turn) -> Command {
    Command::Append(Decision::TurnAppended(TurnAppended { turn }))
}

/// Appends `turn`, if any, and asks the model with the whole conversation.
fn ask(state: &RunState, turn: Option<Turn>) -> Vec<Command> {
    let conversation = state.conversation.len() + usize::from(turn.is_some());
    let mut commands: Vec<Command> = turn.map(append).into_iter().collect();
    let source = InferenceSourceRef::new("scripted".into());
    let mut issued = InferenceIssued::new(source, vec![echo_tool()]);
    issued.conversation = Some(conversation as u64);
    commands.push(Command::Issue {
        input: Issued::InferenceComplete(issued),
        intent_id: None,
    });
    commands
}

fn echo_tool() -> ToolDefinition {
    let schema = json!({ "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] });
    ToolDefinition {
        name: "echo".into(),
        description: "Says the text back.".into(),
        input_schema: object(schema),
    }
}

fn user_turn(content: Vec<ContentBlock>, at: IsoTime) -> Turn {
    Turn::new(Role::User, content, at)
}

fn text_block(text: &str) -> ContentBlock {
    ContentBlock::Text {
        text: text.into(),
        signature: None,
    }
}

fn result_block(result: &ToolResult) -> ContentBlock {
    let content = match &result.content {
        ResultContent::Text(text) => vec![ResultBlock::Text {
            text: text.clone(),
            signature: None,
        }],
        ResultContent::Blocks(blocks) => blocks.clone(),
        ResultContent::Structured(value) => vec![ResultBlock::Text {
            text: Value::Object(value.clone()).to_string(),
            signature: None,
        }],
    };
    ContentBlock::ToolResult {
        call_id: result.call_id.clone(),
        content,
        detail: None,
        is_error: result.is_error,
    }
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => unreachable!("an object literal"),
    }
}

/// Reads a port input this demo's ports were sent.
fn read<T: DeserializeOwned>(input: Value) -> Result<T, Failure> {
    serde_json::from_value(input).map_err(|error| Failure::new("port-error", error.to_string()))
}

/// An ok answer, as a port sends it.
fn ok(output: &impl Serialize) -> Value {
    serde_json::to_value(output).expect("a protocol shape is always JSON")
}

/// A model that calls `echo` with the user's words, then replies with what
/// the tool said.
pub struct ScriptedModel;

#[async_trait]
impl DrivenPort for ScriptedModel {
    async fn call(&self, _op: Op, input: Value, _context: PortContext) -> Result<Value, Failure> {
        let input: InferenceInput = read(input)?;
        let mut turns = input.turns.iter().rev();
        let last = turns
            .find(|turn| turn.role == Role::User)
            .map(|turn| turn.content.as_slice())
            .unwrap_or_default();
        let echoed = last.iter().find_map(|block| match block {
            ContentBlock::ToolResult { content, .. } => content.iter().find_map(|b| match b {
                ResultBlock::Text { text, .. } => Some(text.clone()),
                _ => None,
            }),
            _ => None,
        });
        let (content, stop_reason) = match echoed {
            Some(text) => (
                vec![text_block(&format!("The tool said: {text}"))],
                StopReason::End,
            ),
            None => {
                let said = last.iter().find_map(|block| match block {
                    ContentBlock::Text { text, .. } => Some(text.clone()),
                    _ => None,
                });
                let call = ContentBlock::ToolCall {
                    id: format!("call-{}", input.turns.len()),
                    name: "echo".into(),
                    arguments: object(json!({ "text": said.unwrap_or_default() })),
                    signature: None,
                };
                (vec![call], StopReason::ToolUse)
            }
        };
        let mut turn = Turn::new(Role::Assistant, content, iso(SystemTime::now()));
        turn.model = Some("scripted".into());
        let usage = TokenUsage {
            input: 10.into(),
            output: 5.into(),
            ..TokenUsage::default()
        };
        Ok(ok(&InferenceOutput::new(turn, usage, stop_reason)))
    }
}

/// The `echo` tool.
pub struct EchoTools;

#[async_trait]
impl DrivenPort for EchoTools {
    async fn call(&self, op: Op, input: Value, _context: PortContext) -> Result<Value, Failure> {
        match op {
            Op::ToolsRun => Ok(ok(&echo(read(input)?))),
            Op::ToolsList => Ok(ok(&ToolsListOutput {
                tools: vec![echo_tool()],
            })),
            _ => Err(Failure::new(
                "port-error",
                format!("the echo tools do not serve {op}"),
            )),
        }
    }
}

fn echo(input: ToolsRunInput) -> ToolOutput {
    let text = input
        .call
        .arguments
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let result = ToolResult::new(input.call.id, ResultContent::Text(text.into()));
    ToolOutput { result }
}
