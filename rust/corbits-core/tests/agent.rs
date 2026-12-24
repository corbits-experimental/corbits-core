//! The agent and its tools, where they could go wrong.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::director::{Cause, Command};
use corbits_core::event::classed::{InputEvent, OutcomeEvent};
use corbits_core::event::decision::GateType;
use corbits_core::event::parse_event;
use corbits_core::event::port::{AccessDecision, AccessOutput, AccessRequest, InferenceOutput};
use corbits_core::event::shapes::{ContentBlock, InferenceOptions, InferenceSourceRef, Turn};
use corbits_core::ports::driven::{Access, Inference, InferenceInput, PortContext};
use corbits_core::state::fold;
use corbits_core::testing::{call_tool, say, tokio_clock, Scripted, TestRun};
use corbits_core::{
    async_trait, json, Agent, Director, Failure, Flow, GateAnswer, LocalRuntime, RunStatus,
    RuntimeError, Shape, Shaped, Tool, ToolAnswer, ToolUse, WaitingOn, Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Shaped)]
struct N {
    n: i64,
}

fn echo() -> Tool {
    Tool::new("echo", "Echoes.", |N { n }: N| async move {
        if n == 13 {
            return Err("unlucky");
        }
        Ok(N { n })
    })
}

#[test]
fn a_limit_and_a_temperature_are_options_and_no_more() {
    let agent = || Agent::new("a").system_prompt("Be brief.");
    let set = agent().max_tokens(200).temperature(0.2);
    let by_hand = agent().options(|options| {
        options.max_tokens = std::num::NonZeroU64::new(200);
        options.temperature = Some(0.2.try_into().unwrap());
    });
    assert_eq!(set.hash(), by_hand.hash());
    assert_ne!(set.hash(), agent().hash());
}

#[test]
#[should_panic(expected = "agent a: temperature must be a number of at least 0, was -1")]
fn a_temperature_below_nothing_is_refused_at_once() {
    let _ = Agent::new("a").temperature(-1.0);
}

#[test]
fn a_message_that_comes_while_the_model_thinks_is_answered() {
    let mut run = TestRun::start(Agent::new("a").conversation(), "one");
    run.send("two");
    assert_eq!(run.asked(), ["inference.complete"]);
    run.model_replies("to one");
    // Superseded: asked again with both, and the reply is in no turn.
    assert_eq!(run.asked(), ["inference.complete"]);
    assert_eq!(run.state().conversation.len(), 2);
    run.model_replies("to both");
    let report = run.report();
    assert_eq!(report.reply.as_deref(), Some("to both"));
    assert_eq!(report.waiting_on, Some(WaitingOn::Message));
}

#[test]
fn every_call_of_a_turn_is_answered_before_the_model_is_asked_again() {
    let mut run = TestRun::start(Agent::new("a").tool(echo()), "go");
    run.model_replies(call_tool("echo", json!({ "n": 1 })).and(call_tool("nope", json!({}))));
    run.allow();
    assert_eq!(run.asked(), ["tools.run"]);
    run.tool_fails("echo", Failure::new("port-error", "down"));
    let said = json!(run.state().conversation);
    assert!(said.to_string().contains("echo failed: down"), "{said}");
    assert!(said.to_string().contains("unknown tool nope"));
    run.model_replies("done");
    assert_eq!(run.report().output, Some(json!("done")));
}

#[test]
fn a_model_that_fails_is_asked_again_and_given_up_on() {
    let mut run = TestRun::start(Agent::new("a").retry(2, Duration::from_secs(5)), "go");
    run.model_replies(Failure::new("overloaded", "busy").with_retryable(true));
    assert_eq!(run.report().waiting_on, Some(WaitingOn::Timer));
    run.pass(Duration::from_secs(5));
    run.model_replies(Failure::new("overloaded", "busy").with_retryable(true));
    let error = run.report().error.unwrap();
    assert_eq!(error.message, "inference failed after 2 attempts: busy");
}

#[test]
fn an_agent_stops_at_max_turns() {
    let mut run = TestRun::start(Agent::new("a").tool(echo()).max_turns(1), "go");
    run.model_replies(call_tool("echo", json!({ "n": 1 })));
    assert_eq!(run.report().error.unwrap().code(), Some("max-turns"));
}

#[test]
fn an_agents_hash_is_what_it_decides_by_and_nothing_else() {
    let shape = || Shape::object().required("n", Shape::integer());
    let tool = |name: &str, about: &str, shape: Shape| {
        Tool::with_shape(name, about, shape, |_| async { Ok::<_, Failure>("") })
    };
    let of = || Agent::new("a").tool(tool("echo", "Echoes.", shape().shape()));
    let second = Duration::from_secs(1);
    let agents = [
        of(),
        Agent::new("b").tool(tool("echo", "Echoes.", shape().shape())),
        Agent::new("a"),
        Agent::new("a").tool(tool("echo", "Says it back.", shape().shape())),
        Agent::new("a").tool(tool("repeat", "Echoes.", shape().shape())),
        Agent::new("a").tool(tool("echo", "Echoes.", shape().closed().shape())),
        Agent::new("a").tool(tool("echo", "Echoes.", shape().shape()).needs_approval()),
        of().tool(tool("other", "Echoes.", shape().shape())),
        of().system_prompt("Be brief."),
        of().system_prompt("Be long."),
        of().source("one"),
        of().source("two"),
        of().options(|options| options.temperature = Some(1.0.try_into().unwrap())),
        of().conversation(),
        of().max_turns(3),
        of().retry(7, second),
        of().retry(7, second * 2),
        of().gate_timeout(second),
    ];
    let hashes: Vec<_> = agents.iter().map(Director::hash).collect();
    for (at, hash) in hashes.iter().enumerate() {
        assert!(hash.starts_with("sha256-") && hash.len() == 71, "{hash}");
        let first = hashes.iter().position(|held| held == hash);
        assert_eq!(first, Some(at), "{:?} hashes as another", agents[at]);
    }
    // What a tool does is not known, and its marks for a workflow are nothing
    // an agent decides by.
    let other = |_| async { Err::<String, _>("no") };
    let other = Tool::with_shape("echo", "Echoes.", shape(), other);
    assert_eq!(Agent::new("a").tool(other).hash(), of().hash());
}

/// The input a run opens on, and what the model then reads: each turn's role
/// and words. Or why the run failed.
fn opened(agent: Agent, input: impl Serialize) -> Result<Vec<String>, String> {
    let run = TestRun::start(agent, input);
    if let Some(why) = run.report().error {
        assert_eq!(why.code(), Some("invalid-trigger"));
        return Err(why.message);
    }
    let turns = run.state().conversation.iter();
    let role = |turn: &Turn| json!(turn.role).as_str().unwrap().to_string();
    let said = turns.map(|entry| format!("{}: {}", role(&entry.turn), entry.turn.text()));
    Ok(said.collect())
}

#[test]
fn a_run_opens_on_what_its_input_says() {
    let opens = |input: Value| opened(Agent::new("a"), input);
    let at = "2026-03-02T09:00:00.000Z";
    let text = |text: &str| json!([{ "type": "text", "text": text }]);
    let before = json!([
        { "role": "user", "content": text("Hi."), "at": at },
        { "role": "assistant", "content": text("Yes?"), "at": at },
    ]);
    let said = |all: &[&str]| Ok(all.iter().map(ToString::to_string).collect::<Vec<_>>());
    for (input, turns) in [
        (json!("Go."), said(&["user: Go."])),
        (text("Go."), said(&["user: Go."])),
        (json!({ "content": "Go." }), said(&["user: Go."])),
        (json!({ "content": text("Go.") }), said(&["user: Go."])),
        (
            json!({ "content": "Go.", "conversation": before }),
            said(&["user: Hi.", "assistant: Yes?", "user: Go."]),
        ),
        (
            json!({ "conversation": before }),
            said(&["user: Hi.", "assistant: Yes?"]),
        ),
        // Anything else is its JSON.
        (json!({ "order": 7 }), said(&["user: {\"order\":7}"])),
        (json!([1, 2]), said(&["user: [1,2]"])),
        (json!([]), said(&["user: []"])),
        (json!(7), said(&["user: 7"])),
        (Value::Null, said(&["user: null"])),
    ] {
        assert_eq!(opens(input.clone()), turns, "{input}");
    }
}

#[test]
fn an_input_that_is_nearly_a_conversation_is_refused() {
    let call = json!({ "type": "tool_call", "id": "c1", "name": "echo", "arguments": {} });
    let result = json!({ "type": "tool_result", "callId": "c1", "content": [] });
    let turn = |role: &str, block: &Value| json!({ "role": role, "content": [block], "at": "2026-03-02T09:00:00.000Z" });
    for (input, why) in [
        (
            json!({ "content": "Go.", "order": 7 }),
            "trigger payload: order beside content or conversation",
        ),
        (
            json!({ "content": 7 }),
            "trigger payload: content must be text or a list",
        ),
        (
            json!({ "content": [] }),
            "trigger payload: content must be text or a list",
        ),
        (
            json!({ "conversation": [{ "role": "nobody" }] }),
            "conversation: [0].role",
        ),
        (
            json!({ "conversation": [turn("assistant", &call)] }),
            "conversation: the call c1 has no result",
        ),
        (
            json!({ "conversation": [turn("user", &result)] }),
            "conversation: the result for c1 follows no call of it",
        ),
    ] {
        let error = opened(Agent::new("a"), &input).unwrap_err();
        assert!(error.contains(why), "{input}: {error}");
    }
}

#[test]
fn a_conversation_nobody_began_waits_for_its_first_message() {
    let mut run = TestRun::start(Agent::new("a").conversation(), ());
    assert!(run.asked().is_empty());
    assert_eq!(run.report().waiting_on, Some(WaitingOn::Message));
    run.send("Hi.");
    run.model_replies("Hello.");
    assert_eq!(run.report().reply.as_deref(), Some("Hello."));
}

#[tokio::test]
async fn a_run_opens_on_the_turns_of_another() {
    let writer = Agent::new("writer").system_prompt("Write a one-line tagline.");
    let model = Scripted::new(["Boil water with sunshine, anywhere.", "Sun-boiled water."]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let first = runtime.start(&writer, "A solar kettle.").await.unwrap();
    first.ended().await.unwrap();
    let state = first.state().await.unwrap();
    let turns: Vec<_> = state.conversation.iter().map(|held| &held.turn).collect();
    let input = json!({ "content": "Make it shorter.", "conversation": turns });
    let second = runtime.start(&writer, input).await.unwrap();
    second.ended().await.unwrap();
    let state = second.state().await.unwrap();
    let said: Vec<_> = state
        .conversation
        .iter()
        .map(|held| held.turn.text())
        .collect();
    let expected = [
        "A solar kettle.",
        "Boil water with sunshine, anywhere.",
        "Make it shorter.",
        "Sun-boiled water.",
    ];
    assert_eq!(said, expected);
}

/// An agent that no run could do anything with is refused where it is made.
#[test]
fn an_agent_that_cannot_work_is_refused_where_it_is_made() {
    fn refused(made: impl FnOnce() -> Agent + std::panic::UnwindSafe) -> String {
        let why = std::panic::catch_unwind(made).unwrap_err();
        let said = why.downcast_ref::<String>().cloned();
        said.or_else(|| why.downcast_ref::<&str>().map(ToString::to_string))
            .unwrap()
    }
    let of = || Agent::new("a");
    let second = Duration::from_secs(1);
    let twice = refused(move || of().tool(echo()).tool(echo()));
    assert_eq!(twice, "agent a: two tools are named echo");
    let none = refused(move || of().max_turns(0));
    assert_eq!(none, "agent a: max_turns must be at least 1");
    let none = refused(move || of().retry(0, second));
    assert_eq!(none, "agent a: retry needs at least 1 attempt");
    let none = refused(move || of().gate_timeout(Duration::ZERO));
    assert_eq!(none, "agent a: gate_timeout must be at least a millisecond");
}

#[tokio::test]
async fn an_agent_without_a_model_is_told_before_it_runs() {
    let why =
        "director a asks a model, and none was given: give the builder one by `.inference(..)`";
    // As the runtime is built, when it is given the agent then.
    let built = LocalRuntime::builder().director(Agent::new("a")).build();
    assert_eq!(built.unwrap_err().to_string(), why);
    // As a run starts, when it is given it then: no run is made.
    let runtime = LocalRuntime::builder().build().unwrap();
    let started = runtime.start(&Agent::new("a"), "go").await;
    assert_eq!(started.unwrap_err().to_string(), why);
    // And for a child, by what may start it.
    let parent = Workflow::new("test/parent", "1", |_: Flow, (): ()| async {
        Ok::<_, Failure>(())
    });
    let parent = parent.child(Agent::new("a"));
    let started = runtime.start(&parent, ()).await;
    assert_eq!(started.unwrap_err().to_string(), why);
}

struct AskFirst;

#[async_trait]
impl Access for AskFirst {
    async fn decide(&self, _: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        Ok(AccessOutput::new(AccessDecision::Ask))
    }
}

struct DenyAll;

#[async_trait]
impl Access for DenyAll {
    async fn decide(&self, _: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        let mut output = AccessOutput::new(AccessDecision::Deny);
        output.reason = Some("not on a Sunday".into());
        Ok(output)
    }
}

#[tokio::test]
async fn a_policy_denies_a_call_and_the_model_is_told_why() {
    let model = Scripted::new([call_tool("echo", json!({ "n": 1 })), say("done")]);
    let runtime = LocalRuntime::builder().inference(model).access(DenyAll);
    let runtime = runtime.build().unwrap();
    let agent = Agent::new("a").tool(echo());
    let run = runtime.start(&agent, "go").await.unwrap();
    assert_eq!(run.settled().await.unwrap().reply.as_deref(), Some("done"));
    let state = run.state().await.unwrap();
    let said = json!(state.conversation).to_string();
    assert!(said.contains("not on a Sunday"), "{said}");
    let events = json!(run.events().await.unwrap()).to_string();
    assert!(!events.contains("tools.run"), "{events}");
}

#[tokio::test]
async fn what_a_person_answers_is_the_result_of_a_tool_that_asks() {
    let ask = |_| async { Ok::<_, Failure>(ToolAnswer::ask(json!({ "which": "colour" }))) };
    let ask = Tool::with_shape("ask", "Asks.", Shape::object(), ask);
    let model = Scripted::new([call_tool("ask", json!({})), say("Blue it is.")]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime
        .start(&Agent::new("a").tool(ask), "go")
        .await
        .unwrap();
    let report = run.settled().await.unwrap();
    assert_eq!(report.waiting_on, Some(WaitingOn::Answer));
    let gate = &report.gates[0];
    assert_eq!(gate.gate_type, GateType::Answer);
    assert_eq!(json!(gate)["request"], json!({ "which": "colour" }));
    run.answer(gate, GateAnswer::content("blue")).await.unwrap();
    let report = run.settled().await.unwrap();
    assert_eq!(report.reply.as_deref(), Some("Blue it is."));
    let state = run.state().await.unwrap();
    let said = json!(state.conversation).to_string();
    assert!(said.contains("\"blue\""), "{said}");
}

#[tokio::test]
async fn a_policy_puts_a_call_to_a_person() {
    let model = Scripted::new([call_tool("echo", json!({ "n": 1 })), say("done")]);
    let runtime = LocalRuntime::builder()
        .inference(model)
        .access(AskFirst)
        .build()
        .unwrap();
    let run = runtime
        .start(&Agent::new("a").tool(echo()), "go")
        .await
        .unwrap();
    let report = run.settled().await.unwrap();
    let gate = &report.gates[0];
    assert_eq!(gate.call.as_ref().unwrap().name, "echo");
    let wrong = run
        .answer(gate, GateAnswer::content("yes"))
        .await
        .unwrap_err();
    assert!(matches!(&wrong, RuntimeError::Refused(why) if why.code() == Some("invalid-request")));
    run.answer(gate, GateAnswer::approved()).await.unwrap();
    // Told at once, though the first answer was only just sent.
    let report = run.settled().await.unwrap();
    assert_eq!(report.reply.as_deref(), Some("done"));
    let closed = run.answer(gate, GateAnswer::approved()).await.unwrap_err();
    assert!(matches!(closed, RuntimeError::Refused(why) if why.code() == Some("run-ended")));
}

#[tokio::test]
async fn a_tool_that_fails_or_is_called_wrong_is_told_to_the_model() {
    let model = Scripted::new([
        call_tool("echo", json!({ "n": "x" })),
        call_tool("echo", json!({ "n": 13 })),
        say("done"),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime
        .start(&Agent::new("a").tool(echo()), "go")
        .await
        .unwrap();
    run.settled().await.unwrap();
    let said = json!(run.state().await.unwrap().conversation).to_string();
    assert!(
        said.contains("arguments for echo: n must be an integer"),
        "{said}"
    );
    assert!(said.contains("unlucky"));
}

#[tokio::test]
async fn a_tool_that_needs_approval_waits_for_it() {
    let model = || Scripted::new([call_tool("echo", json!({ "n": 1 })), say("done")]);
    let agent = Agent::new("a").tool(echo().needs_approval());
    assert_ne!(agent.hash(), Agent::new("a").tool(echo()).hash());
    let runtime = LocalRuntime::builder().inference(model()).build().unwrap();
    let run = runtime.start(&agent, "go").await.unwrap();
    let report = run.settled().await.unwrap();
    assert_eq!(report.waiting_on, Some(WaitingOn::Answer));
    let gate = report.gates[0].gate_id.to_string();
    run.answer(&*gate, GateAnswer::denied("no")).await.unwrap();
    run.settled().await.unwrap();
    let said = json!(run.state().await.unwrap().conversation).to_string();
    assert!(said.contains("was declined: no."), "{said}");
}

// What only the types could get wrong.

#[derive(Debug)]
struct Odd;
impl std::fmt::Display for Odd {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("odd")
    }
}
impl std::error::Error for Odd {}

async fn plain(n: N) -> Result<i64, Odd> {
    if n.n == 1 {
        Err(Odd)
    } else {
        Ok(n.n)
    }
}
async fn boxed(_: N) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    Err(Failure::new("mine", "said so").into())
}
async fn whole(n: N, tool_use: ToolUse) -> Result<ToolAnswer, String> {
    let run = tool_use.context.run_id.to_string();
    Ok(ToolAnswer::ask(format!("{}?", n.n)).with_detail(run))
}
async fn shapeless(tool_use: ToolUse) -> Result<String, String> {
    Ok(tool_use.call.name)
}

#[test]
fn tools_take_every_kind_of_function() {
    let shape = Shape::object().required("n", Shape::integer());
    for tool in [
        Tool::new("plain", "", plain),
        Tool::new("boxed", "", boxed),
        Tool::new("whole", "", whole),
        Tool::with_shape("shapeless", "", shape, shapeless),
    ] {
        assert_eq!(tool.definition().input_schema["type"], "object");
    }
}

#[tokio::test]
async fn what_the_model_was_asked_is_read_from_the_script() {
    let model = Arc::new(Scripted::new([say("ok")]));
    let runtime = LocalRuntime::builder().inference(model.clone());
    let agent = Agent::new("a").options(|o| o.temperature = Some(0.0.try_into().unwrap()));
    runtime.build().unwrap().run(&agent, "hi").await.unwrap();
    let asked = model.asked();
    assert_eq!(asked.len(), 1);
    let options = asked[0].options.as_ref().unwrap();
    assert_eq!(options.temperature, Some(0.0.try_into().unwrap()));
}

// The TypeScript SDK's agent, decision by decision.

/// An agent as the rows describe one, unless it has what this crate's does not.
fn described(agent: &Value) -> Option<Agent> {
    let mut made = Agent::new(agent["id"].as_str()?);
    let mut tools = 0;
    for (key, value) in agent.as_object()? {
        made = match key.as_str() {
            "id" => made,
            "systemPrompt" => made.system_prompt(value.as_str()?),
            "source" => {
                made.source(serde_json::from_value::<InferenceSourceRef>(value.clone()).ok()?)
            }
            "inference" if value.get("stub").is_none() => {
                let asked: InferenceOptions = serde_json::from_value(value.clone()).ok()?;
                made.options(|options| {
                    let system_prompt = options.system_prompt.take();
                    *options = asked;
                    options.system_prompt = options.system_prompt.take().or(system_prompt);
                })
            }
            "maxTurns" => made.max_turns(value.as_u64()?),
            "conversation" if value == "open" => made.conversation(),
            "conversation" if value == "single" => made,
            "retry" => {
                let attempts = u32::try_from(value["attempts"].as_u64()?).ok()?;
                let backoff = value["backoffMs"].as_u64()?;
                made.retry(attempts, Duration::from_millis(backoff))
            }
            "gateTimeoutMs" => made.gate_timeout(Duration::from_millis(value.as_u64()?)),
            "tools" => {
                for tool in value.as_array()? {
                    tool.get("inputSchema")?;
                    tools += 1;
                    let ran = |_| async { Ok::<_, Failure>(()) };
                    let (name, about) = (tool["name"].as_str()?, tool["description"].as_str()?);
                    made = made.tool(Tool::with_shape(name, about, Shape::object(), ran));
                }
                made
            }
            _ => return None,
        };
    }
    (tools > 0).then_some(made)
}

fn cause(given: &Value) -> Cause {
    let event = || serde_json::to_string(&given["event"]).unwrap();
    match given["type"].as_str().unwrap() {
        "started" => Cause::Started {
            at: serde_json::from_value(given["at"].clone()).unwrap(),
        },
        "input" => Cause::Input {
            event: Box::new(serde_json::from_str::<InputEvent>(&event()).unwrap()),
        },
        "outcome" => Cause::Outcome {
            event: Box::new(serde_json::from_str::<OutcomeEvent>(&event()).unwrap()),
            intent: Box::new(serde_json::from_value(given["intent"].clone()).unwrap()),
        },
        other => panic!("no cause {other}"),
    }
}

fn decides(agent: &Agent, log: &Value, on: &Value) -> Value {
    let log = log.as_array().unwrap().iter().cloned();
    let log: Vec<_> = log.map(|event| parse_event(event).unwrap()).collect();
    let commands = agent.decide(&fold(&log, None), &cause(on)).unwrap();
    commands.iter().map(Command::to_json).collect()
}

/// `ours` against a row's answer. A text is matched by its parts where the row
/// says so. Two things are written otherwise on purpose: a tool's schema says
/// that it is of an object, and `max_turns` has Rust's name.
fn same(theirs: &Value, ours: &Value) -> bool {
    match (theirs, ours) {
        (Value::Object(theirs), Value::String(ours)) => {
            let parts = theirs.get("$text").and_then(Value::as_array);
            let within = |part: &Value| ours.contains(part.as_str().unwrap());
            parts.is_some_and(|parts| parts.iter().all(within))
        }
        (Value::Object(theirs), Value::Object(ours)) => {
            theirs.len() == ours.len()
                && theirs.iter().all(|(key, theirs)| {
                    let empty = key == "inputSchema" && *theirs == json!({});
                    let held = ours.get(key);
                    held.is_some_and(|ours| empty || same(theirs, ours))
                })
        }
        (Value::Array(theirs), Value::Array(ours)) => {
            let mut both = theirs.iter().zip(ours);
            theirs.len() == ours.len() && both.all(|(theirs, ours)| same(theirs, ours))
        }
        (Value::String(theirs), Value::String(ours)) => {
            theirs.replace("maxTurns", "max_turns") == *ours
        }
        _ => theirs == ours,
    }
}

/// What a row asks of an agent that this one does not do: to compact.
const COMPACTS: [&str; 3] = [
    "a-summary-request-that-fails-fails-the-run-with-its-fail",
    "on-an-inference-s-context-overflow-failure-the-agent-iss",
    "on-the-summary-s-outcome-the-agent-appends-turn-compacte",
];

/// The rows of `agent/<name>.jsonl`.
fn rows(name: &str) -> Vec<Value> {
    let path = format!("../../packages/protocol/src/conformance/agent/{name}.jsonl");
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    let rows = std::fs::read_to_string(path).unwrap();
    let rows = rows.lines().map(|row| serde_json::from_str(row).unwrap());
    rows.collect()
}

#[test]
fn a_message_is_shown_as_the_typescript_agent_shows_it() {
    let agent = Agent::new("a").conversation();
    let run = TestRun::start(agent.clone(), ());
    for row in rows("show") {
        let sent = json!({ "type": "input", "event": {
            "v": 1, "seq": 9, "id": "e9", "runId": "r", "at": "2026-03-02T09:00:00.000Z",
            "actor": { "executorId": "test", "lease": 1 }, "kind": "input.message", "data": { "inputId": "i", "message": row["given"]["message"] },
        } });
        let commands = agent.decide(run.state(), &cause(&sent)).unwrap();
        let turn = commands[0].to_json()["event"]["data"]["turn"]["content"].take();
        let answer = match &row["answer"] {
            Value::String(text) => json!([{ "type": "text", "text": text }]),
            blocks => blocks.clone(),
        };
        assert_eq!(turn, answer, "{}", row["id"]);
    }
}

#[test]
fn an_agent_decides_as_the_typescript_one_does() {
    let (mut asked, mut wrong) = (0, Vec::new());
    for row in rows("decide") {
        let (id, given) = (row["id"].as_str().unwrap(), &row["given"]);
        let Some(agent) = described(&given["agent"]) else {
            continue;
        };
        if COMPACTS.contains(&id) {
            continue;
        }
        asked += 1;
        let ours = decides(&agent, &given["log"], &given["cause"]);
        if !same(&row["answer"], &ours) {
            let theirs = &row["answer"];
            wrong.push(format!("{id}\n  theirs {theirs}\n  ours   {ours}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert_eq!(asked, 72);
}

/// Whatever comes, in an order that is the same each time.
#[derive(Clone)]
struct Chance(Arc<Mutex<u64>>);

impl Chance {
    fn below(&self, most: u64) -> u64 {
        let mut state = self.0.lock().unwrap();
        *state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963);
        (*state >> 33) % most
    }

    fn of<T: Clone>(&self, choices: &[T]) -> T {
        let most = u64::try_from(choices.len()).unwrap();
        choices[usize::try_from(self.below(most)).unwrap()].clone()
    }
}

#[async_trait]
impl Inference for Chance {
    async fn complete(
        &self,
        input: InferenceInput,
        context: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let call = || {
            let name = self.of(&["count", "count", "find", "nobody's"]);
            call_tool(name, json!({ "n": self.below(9) }))
        };
        tokio::time::sleep(Duration::from_millis(self.below(40))).await;
        let reply = match self.below(9) {
            0 => Failure::new("overloaded", "busy")
                .with_retryable(true)
                .into(),
            1 => Failure::new("interrupted", "cut short").into(),
            2 => {
                let mut failure = Failure::new("rate-limited", "slowly").with_retryable(true);
                failure.retry_after_ms = Some(2_500.0.try_into().unwrap());
                failure.into()
            }
            3 if self.below(4) == 0 => Failure::new("invalid-request", "no").into(),
            3 | 4 => call().and(call()).and(call()),
            5 | 6 => call(),
            _ => say("So it is."),
        };
        // A call's id is its own in the run, as a provider's is.
        let mut output = Scripted::new([reply]).complete(input, context).await?;
        for block in &mut output.turn.content {
            if let ContentBlock::ToolCall { id, .. } = block {
                *id = format!("{id}-{}", self.below(u64::MAX));
            }
        }
        Ok(output)
    }
}

#[async_trait]
impl Access for Chance {
    async fn decide(&self, _: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        let (allow, ask, deny) = (
            AccessDecision::Allow,
            AccessDecision::Ask,
            AccessDecision::Deny,
        );
        let decision = self.of(&[allow, allow, allow, ask, deny]);
        if self.below(12) == 0 {
            return Err(Failure::new("port-error", "the policy is away"));
        }
        let mut output = AccessOutput::new(decision);
        output.reason = self.of(&[None, Some("it is late".to_string())]);
        output.request = self.of(&[None, Some(json!({ "why": "to be sure" }))]);
        Ok(output)
    }
}

impl Chance {
    fn tool(&self, name: &str) -> Tool {
        let chance = self.clone();
        let ran = move |_| {
            let chance = chance.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(chance.below(40))).await;
                match chance.below(6) {
                    0 => Err(Failure::new("lost", "it is not there")),
                    1 => Ok(ToolAnswer::ask(json!({ "which": "one" }))),
                    2 => Ok(json!({ "found": 1.5, "of": [1, 2] }).into()),
                    3 => Ok(ToolAnswer::from("some").with_detail(json!({ "in": "a book" }))),
                    _ => Ok("found".into()),
                }
            }
        };
        Tool::with_shape(name, "Does it.", Shape::object(), ran)
    }

    fn answer(&self, gate: GateType) -> GateAnswer {
        let answer = match gate {
            GateType::Answer => json!({ "content": "the blue one" }),
            _ if self.below(2) == 0 => json!({ "decision": "approved" }),
            _ => json!({ "decision": "denied", "reason": self.of(&["", " no ", "Not today."]) }),
        };
        serde_json::from_value(answer).unwrap()
    }

    /// A run of an agent, with everything that can come to it.
    async fn run(&self, agent: &Agent) -> Vec<Value> {
        let runtime = LocalRuntime::builder()
            .inference(self.clone())
            .access(self.clone())
            .clock(tokio_clock("2026-03-02T09:00:00Z"))
            .build()
            .unwrap();
        let begins = [
            json!("Go."),
            json!({ "a": 1, "b": 2.50 }),
            json!({ "content": "Go on." }),
        ];
        let run = runtime.start(agent, self.of(&begins)).await.unwrap();
        for _ in 0..12 {
            let report = run.settled().await.unwrap();
            if report.status != RunStatus::Running {
                break;
            }
            if let Some(gate) = report.gates.first() {
                if self.below(5) == 0 {
                    // Longer than the gate waits.
                    tokio::time::sleep(Duration::from_secs(61)).await;
                    continue;
                }
                let answer = self.answer(gate.gate_type);
                // Its time may have come just now.
                let _ = run.answer(gate, answer).await;
            }
            if self.below(3) == 0 || report.gates.is_empty() {
                let _ = run.send("And then?").await;
            }
        }
        let _ = run.cancel("enough").await;
        run.ended().await.unwrap();
        let events = run.events().await.unwrap();
        events.iter().map(|event| json!(event)).collect()
    }
}

/// Every decision that a log holds: the log until it, and what it is on.
fn decisions(log: &[Value]) -> Vec<(&[Value], Value)> {
    let mut decisions = vec![(&log[..2], json!({ "type": "started", "at": log[0]["at"] }))];
    for (at, event) in log.iter().enumerate() {
        let kind = event["kind"].as_str().unwrap();
        if kind.starts_with("run.") && at > 0 {
            break;
        }
        let cause = if kind.starts_with("outcome.") {
            let of = |held: &&Value| {
                let asks = held["kind"].as_str().unwrap().starts_with("intent.");
                asks && held["data"]["intentId"] == event["data"]["intentId"]
            };
            let intent = log[..at].iter().find(of).unwrap();
            json!({ "type": "outcome", "event": event, "intent": intent })
        } else if kind.starts_with("input.") && kind != "input.refused" {
            json!({ "type": "input", "event": event })
        } else {
            continue;
        };
        decisions.push((&log[..=at], cause));
    }
    decisions
}

#[tokio::test(start_paused = true)]
#[ignore = "needs bun"]
async fn whole_runs_are_decided_as_the_typescript_agent_decides_them() {
    let tool = |name: &str| json!({ "name": name, "description": "Does it.", "inputSchema": {} });
    let (mut asked, mut answers) = (Vec::new(), Vec::new());
    let mut kinds = BTreeMap::new();
    for seed in 0..40 {
        let chance = Chance(Arc::new(Mutex::new(seed)));
        let given = json!({
            "id": "a", "systemPrompt": "Be brief.", "tools": [tool("count"), tool("find")],
            "maxTurns": 4, "retry": { "attempts": 3, "backoffMs": 100 },
            "conversation": chance.of(&["single", "open", "open"]), "gateTimeoutMs": 60_000,
        });
        // As described, but with tools that do something.
        let of = |open: bool| {
            let agent = Agent::new("a").system_prompt("Be brief.").max_turns(4);
            let agent = agent.retry(3, Duration::from_millis(100));
            let agent = agent.gate_timeout(Duration::from_secs(60));
            let agent = agent.tool(chance.tool("count")).tool(chance.tool("find"));
            if open {
                agent.conversation()
            } else {
                agent
            }
        };
        let agent = of(given["conversation"] == "open");
        let log = chance.run(&agent).await;
        for (log, cause) in decisions(&log) {
            let ours = decides(&agent, &json!(log), &cause);
            for command in ours.as_array().unwrap() {
                let of = [
                    &command["event"]["kind"],
                    &command["op"],
                    &command["error"]["code"],
                ];
                let of = of.into_iter().find_map(Value::as_str).unwrap_or("complete");
                *kinds.entry(of.to_string()).or_insert(0) += 1;
            }
            asked.push(json!({ "agent": given, "log": log, "cause": cause }).to_string());
            answers.push(ours);
        }
    }
    let path = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("agent-decisions.jsonl");
    std::fs::write(&path, asked.join("\n")).unwrap();
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/conformance/ts/agent.ts");
    let output = std::process::Command::new("bun")
        .arg(script)
        .arg(&path)
        .output();
    let output = output.expect("bun runs conformance/ts/agent.ts");
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{said}");
    let theirs = String::from_utf8(output.stdout).unwrap();
    assert_eq!(theirs.lines().count(), answers.len());
    println!("{} decisions: {kinds:?}", answers.len());
    for ((theirs, ours), asked) in theirs.lines().zip(&answers).zip(&asked) {
        let theirs: Value = serde_json::from_str(theirs).unwrap();
        assert!(
            same(&theirs, ours),
            "on {asked}\n  theirs {theirs}\n  ours   {ours}"
        );
    }
    for kind in [
        "max-turns",
        "timer.set",
        "gate.opened",
        "gate.cleared",
        "run",
    ] {
        assert!(kinds.contains_key(kind), "no run came to {kind}: {kinds:?}");
    }
}
