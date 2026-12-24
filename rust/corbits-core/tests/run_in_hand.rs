//! What a caller does with a run it holds: finds and answers a gate, opens a
//! child, attaches, erases, forks; and the stores and errors it meets on the
//! way.

use std::collections::BTreeSet;

use corbits_core::blobs::store::{BlobPart, MemoryBlobs};
use corbits_core::crypto::SigningKey;
use corbits_core::document::{call, compute, DocumentBuilder, FunctionName, Registry};
use corbits_core::event::decision::{BytesRef, ValueRef};
use corbits_core::event::shapes::{Attachment, InboundMessage, MediaSource};
use corbits_core::event::text::BlobName;
use corbits_core::event::Event;
use corbits_core::integrity_sha256::Sha256Scheme;
use corbits_core::node::NodeError;
use corbits_core::ports::{PortError, ReadRequest};
use corbits_core::testing::{call_tool, say, Scripted, TestRun};
use corbits_core::{
    json, tool, Agent, DirectorName, Failure, Flow, Gate, GateAnswer, LocalRuntime, Name, Removal,
    Run, RuntimeError, Stores, Workflow,
};

type Tested = Result<(), Box<dyn std::error::Error>>;

/// Ships a version.
#[tool(needs_approval)]
fn deploy(version: u32) -> String {
    format!("version {version} is out")
}

fn releaser() -> Agent {
    Agent::new("releaser").tool(deploy::tool()).conversation()
}

/// A model that asks for two calls of one tool at once.
fn two_at_once() -> Scripted {
    let one = |version| call_tool("deploy", json!({ "version": version }));
    Scripted::new([one(1).and(one(2)), say("Both are out.")])
}

// --- Gates ---

#[tokio::test]
async fn two_calls_of_one_tool_are_answered_in_the_order_they_were_made() -> Tested {
    let runtime = LocalRuntime::builder().inference(two_at_once()).build()?;
    let run = runtime.start(&releaser(), "Ship both.").await?;

    let first = run.gate("deploy").await?;
    assert_eq!(first.call.as_ref().unwrap().arguments["version"], 1);
    run.answer(&first, GateAnswer::approved()).await?;
    let second = run.gate("deploy").await?;
    assert_eq!(second.call.as_ref().unwrap().arguments["version"], 2);
    run.answer(&second, GateAnswer::denied("not this one"))
        .await?;

    run.settled().await?;
    let state = run.state().await?;
    let told = corbits_core::readers::tool_results(&state);
    let told: Vec<&str> = told.iter().map(|result| &*result.text).collect();
    assert!(told.contains(&"version 1 is out"), "{told:?}");
    assert!(
        told.iter().any(|said| said.contains("not this one")),
        "{told:?}"
    );
    Ok(())
}

#[tokio::test]
async fn a_gate_is_answered_by_the_name_of_its_tool() -> Tested {
    let runtime = LocalRuntime::builder().inference(two_at_once()).build()?;
    let run = runtime.start(&releaser(), "Ship both.").await?;
    run.settled().await?;

    let why = run.answer("deplyo", GateAnswer::approved()).await;
    let why = why.unwrap_err();
    assert_eq!(why.code(), Some("not-found"));
    let said = why.to_string();
    assert!(said.contains("it asks approval-"), "{said}");
    assert_eq!(said.matches(" (deploy)").count(), 2, "{said}");
    let why = run.gate("deplyo").await.unwrap_err();
    assert_eq!(why.code(), Some("no-such-gate"));
    assert_eq!(why.to_string().matches(" (deploy)").count(), 2, "{why}");

    run.answer("deploy", GateAnswer::denied("no")).await?;
    run.answer("deploy", GateAnswer::approved()).await?;
    run.settled().await?;
    let state = run.state().await?;
    let told = corbits_core::readers::tool_results(&state);
    assert_eq!(told[1].text, "version 2 is out");
    Ok(())
}

#[test]
fn a_test_run_answers_several_calls_of_one_tool_as_a_run_does() {
    let mut run = TestRun::start(releaser(), "Ship both.");
    let one = |version| call_tool("deploy", json!({ "version": version }));
    run.model_replies(one(1).and(one(2)));
    // A policy allows both, and the tool itself asks a person.
    run.allow();
    run.allow();
    run.answer("deploy", GateAnswer::denied("no"));
    run.answer("deploy", GateAnswer::approved());
    assert_eq!(run.tool_calls()[0].arguments["version"], 2);
}

async fn asks_twice(flow: Flow, (): ()) -> Result<(), Failure> {
    flow.ask(Gate::approval("manager")).approved().await?;
    flow.ask(Gate::approval("manager")).approved().await
}

/// A second click on yes must not approve the next question.
#[tokio::test]
async fn an_answer_sent_twice_is_none_to_a_later_gate_of_the_step() -> Tested {
    let runtime = LocalRuntime::builder().build()?;
    let twice = Workflow::new("twice", "1", asks_twice);
    let run = runtime.start(&twice, ()).await?;
    run.settled().await?;
    run.answer("manager", GateAnswer::approved()).await?;
    run.settled().await?;
    let why = run.answer("manager", GateAnswer::approved()).await;
    let why = why.unwrap_err();
    assert!(why.to_string().contains("it asks manager-2"), "{why}");
    // Whoever waits for the step's gate is given the one that is open.
    let gate = run.gate("manager").await?;
    assert_eq!(&*gate.gate_id, "manager-2");
    Ok(())
}

// --- Children ---

const WRITER: DirectorName<String, String> = DirectorName::new("writer");

async fn writes(flow: Flow, (): ()) -> Result<String, Failure> {
    flow.child(WRITER, "a poem").await?;
    flow.child(WRITER, &"a song".to_string()).await
}

async fn fails(_: Flow, (): ()) -> Result<(), Failure> {
    Err(Failure::new("closed", "on Sundays"))
}

async fn waits(flow: Flow, (): ()) -> Result<(), Failure> {
    flow.message().await?;
    Ok(())
}

#[tokio::test]
async fn a_child_is_opened_by_its_step() -> Tested {
    let model = Scripted::new(["Roses.", "La la."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let pipeline = Workflow::new("pipeline", "1", writes).child(Agent::new(WRITER));
    let run = runtime.start(&pipeline, ()).await?;
    run.ended().await?;
    let first = run.child("writer").await?;
    let second = run.child("writer-2").await?;
    assert_eq!(first.output::<String>().await?, "Roses.");
    assert_eq!(second.output::<String>().await?, "La la.");
    let why = run.child("editor").await.unwrap_err();
    assert_eq!(why.code(), Some("not-found"));
    assert!(
        why.to_string().contains("these did: writer, writer-2"),
        "{why}"
    );
    Ok(())
}

#[tokio::test]
async fn a_run_with_no_child_says_so_or_why_it_failed() -> Tested {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime
        .start(&Workflow::new("waits", "1", waits), ())
        .await?;
    run.settled().await?;
    let why = run.child("writer").await.unwrap_err();
    assert!(why.to_string().ends_with("it started none"), "{why}");

    let run = runtime
        .start(&Workflow::new("fails", "1", fails), ())
        .await?;
    run.ended().await?;
    let why = run.child("writer").await.unwrap_err();
    assert!(matches!(&why, RuntimeError::Failed(why) if why.code() == Some("closed")));
    Ok(())
}

// --- Bytes, values and forks ---

fn spilled(events: &[Event]) -> Vec<ValueRef> {
    events.iter().flat_map(Event::spilled).collect()
}

/// A run that was sent a photo and ended, its stores, and the photo's blob.
async fn shown_a_photo(stores: Stores) -> Result<(Run, Stores, BlobName), RuntimeError> {
    let runtime = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new(["Ready.", "A square."]))
        .build()?;
    let looker = Agent::new("looker").conversation();
    let run = runtime.start(&looker, "Hello.").await?;
    run.settled().await?;

    let source = run.attach(b"\x89PNG", "image/png").await?;
    let photo = Attachment::new("photo.png", source).map_err(RuntimeError::Refused)?;
    let blob = photo.blob.clone();
    assert_eq!(photo.size, 4);
    let mut message = InboundMessage::from("What is this?");
    message.attachments = Some(vec![photo]);
    run.send(message).await?;
    run.settled().await?;
    run.cancel("enough").await?;
    run.ended().await?;
    Ok((run, stores, blob))
}

async fn holds(stores: &Stores, run: &Run, blob: &BlobName) -> bool {
    let blobs = stores.blobs.as_ref().expect("in memory there are blobs");
    let held = blobs.get(run.id(), blob, BlobPart::Content).await;
    held.unwrap().is_some()
}

#[tokio::test]
async fn an_image_is_no_spilled_value_and_goes_by_its_blob() -> Tested {
    let (run, stores, blob) = shown_a_photo(Stores::in_memory()).await?;
    let log = stores.log.read(ReadRequest::new(run.id().clone())).await?;
    let mut listed = log.iter().flat_map(|event| event.blobs.iter().flatten());
    assert!(listed.any(|entry| entry.blob == blob), "the log names it");
    assert_eq!(spilled(&log), [], "every value is in its event");

    let bytes = ValueRef::Bytes(BytesRef { blob: blob.clone() });
    run.remove(&Removal::named([bytes])).await?;
    assert!(!holds(&stores, &run, &blob).await);
    Ok(())
}

#[tokio::test]
async fn each_spilled_value_is_told_once_and_takes_the_bytes_it_names() -> Tested {
    let spilling = Stores::in_memory().spill_over(0);
    let (run, stores, blob) = shown_a_photo(spilling).await?;
    let log = stores.log.read(ReadRequest::new(run.id().clone())).await?;
    let values = spilled(&log);
    let told: Vec<String> = values
        .iter()
        .map(|value| json!(value).to_string())
        .collect();
    let once: BTreeSet<&String> = told.iter().collect();
    assert_eq!(once.len(), told.len(), "{told:?}");

    assert!(holds(&stores, &run, &blob).await);
    run.remove(&Removal::named(values)).await?;
    assert!(!holds(&stores, &run, &blob).await);
    Ok(())
}

#[test]
fn a_message_attaches_no_url() {
    let source = json!({ "kind": "url", "mediaType": "image/png", "url": "https://a.example/b" });
    let source: MediaSource = serde_json::from_value(source).unwrap();
    let why = Attachment::new("b.png", source).unwrap_err();
    assert_eq!(why.code(), Some("invalid-request"));
}

#[tokio::test]
async fn an_ended_run_loses_its_values_and_the_log_says_who_asked() -> Tested {
    let runtime = LocalRuntime::builder()
        .stores(Stores::in_memory().spill_over(0))
        .inference(Scripted::new(["Noted."]))
        .build()?;
    let run = runtime
        .start(&Agent::new("clerk"), "My PIN is 4921.")
        .await?;
    run.ended().await?;
    let pat = corbits_core::Principal::new("pat")?;
    run.remove(&Removal::values().by(pat)).await?;
    let events = run.events().await?;
    let last = json!(events.last().ok_or("it has events")?);
    assert_eq!(last["kind"], "values.erased");
    assert_eq!(last["data"]["principal"], "pat");
    // Words, for four digits alone also turn up in an id or a hash.
    assert!(!json!(events).to_string().contains("My PIN is"));
    Ok(())
}

#[tokio::test]
async fn a_fork_goes_its_own_way() -> Tested {
    let model = Scripted::new(["Pasta or rice?", "Tomato?", "Risotto?"]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let cook = Agent::new("cook").conversation();
    let run = runtime.start(&cook, "Hello!").await?;
    let head = run.settled().await.map(|_| run.events())?.await?.len() as u64;
    run.send("Pasta.").await?;
    run.settled().await?;
    let fork = run.fork(head).await?;
    assert_ne!(fork.id(), run.id());
    fork.send("Rice.").await?;
    assert_eq!(fork.settled().await?.reply.as_deref(), Some("Risotto?"));
    assert_eq!(run.report().await?.reply.as_deref(), Some("Tomato?"));
    assert_eq!(run.fork(9_999).await.unwrap_err().code(), Some("not-found"));
    Ok(())
}

// --- Stores ---

#[test]
#[should_panic(expected = "seal a log before `spill_over`")]
fn a_log_that_spills_is_not_sealed() {
    let _ = Stores::in_memory()
        .spill_over(0)
        .sealed_by(Sha256Scheme::default());
}

#[test]
#[should_panic(expected = "give them blobs before `spill_over`")]
fn stores_that_spill_take_no_other_blobs() {
    let _ = Stores::in_memory()
        .spill_over(0)
        .with_blobs(MemoryBlobs::default());
}

#[test]
fn a_log_set_by_hand_is_not_taken_for_one_that_spills() {
    let mut stores = Stores::in_memory().spill_over(0);
    stores.log = Stores::in_memory().log;
    let _ = stores.sealed_by(Sha256Scheme::default());
}

// --- Proofs ---

#[test]
fn a_proof_holds_by_the_key_that_made_it_alone() -> Tested {
    let (ada, bob) = (SigningKey::generate()?, SigningKey::generate()?);
    let proof = ada.prove(b"yes");
    assert!(proof.holds_by(&ada.verifying_key(), b"yes"));
    assert!(!proof.holds_by(&ada.verifying_key(), b"no"));
    assert!(!proof.holds_by(&bob.verifying_key(), b"yes"));
    // One that claims to be hers, and is his.
    let mut forged = bob.prove(b"yes");
    forged.key = proof.key.clone();
    assert!(!forged.holds_by(&ada.verifying_key(), b"yes"));
    let name = ada.verifying_key().tagged();
    let named = corbits_core::crypto::VerifyingKey::from_tagged(&name)?;
    assert_eq!(named, ada.verifying_key());
    Ok(())
}

// --- Errors ---

/// What `main` prints of an `Err` is its `Debug`.
#[test]
fn errors_print_in_words() {
    let declined = Failure::new("card-declined", "no money on it");
    assert_eq!(format!("{declined:?}"), "card-declined: no money on it");
    let more = declined.clone().with_retryable(false).with_rule("T1");
    let said = "card-declined: no money on it (rule: T1, retryable: false)";
    assert_eq!(format!("{more:?}"), said);
    let mut bare = declined.clone();
    bare.code = None;
    assert_eq!(format!("{bare:?}"), "no money on it (no code)");

    let why = NodeError::from(declined);
    assert_eq!(format!("{why:?}"), "card-declined: no money on it");
    let why = Name::new("no name").unwrap_err();
    assert_eq!(format!("{why:?}"), why.to_string());
    let why = PortError::new("the disk").with_source("it is full");
    assert_eq!(format!("{why:?}"), "the disk: it is full");
}

// --- Names ---

#[test]
fn a_text_in_a_variable_names_what_a_text_does() -> Tested {
    const TRIM: FunctionName<String, String> = FunctionName::new("trim");
    let name = "trim".to_string();
    let trim = |text: String| text.trim().to_string();
    let mut doc = DocumentBuilder::new("tidy");
    let text = doc.input::<String>();
    let tidy = doc.add("tidy", compute(TRIM).input(&text));
    doc.output(&tidy);
    let document = doc.build()?;
    Registry::new().function(&name, "1", trim).load(&document)?;

    let source = "fast".to_string();
    let _ = Agent::new("a").source(&source);
    let _ = Agent::new("a").source(source);
    let text = InboundMessage::from(std::borrow::Cow::Borrowed("hi"));
    assert_eq!(text.content.as_deref(), Some("hi"));
    Ok(())
}

/// Wraps it.
#[tool]
fn wrap(paper: Option<String>) -> String {
    paper.unwrap_or_default()
}

/// Picks a paper.
#[tool]
fn pick() -> String {
    "red".into()
}

#[tokio::test]
async fn what_a_skipped_step_gives_is_read_as_none() -> Tested {
    let mut doc = DocumentBuilder::new("gift");
    let gift = doc.input::<bool>();
    let paper = doc.add("pick", call!(pick {}).when(&gift));
    let wrapped = doc.add(
        "wrap",
        call!(wrap {
            paper: paper.optional()
        })
        .after(&paper),
    );
    doc.output(&wrapped);
    let tools = [pick::tool(), wrap::tool()];
    let gift = Registry::new().tools(tools).load(&doc.build()?)?;
    let runtime = LocalRuntime::builder().build()?;
    for (is_gift, paper) in [(true, "red"), (false, "")] {
        let run = runtime.start(&gift, is_gift).await?;
        assert_eq!(run.output::<String>().await?, paper);
    }
    Ok(())
}
