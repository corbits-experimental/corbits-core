//! Context the model did not ask for. `Agent` is a loop that is closed; one
//! that does more is a `DirectorFn` of your own, over the same conversation.
//! This one searches a knowledge base with each message, and only then asks
//! the model, which is shown the passages beside the conversation. The search
//! and the passages are in the log like any other event.
//! `cargo run --example retrieve-before-each-call`

use std::sync::Arc;

use corbits_core::event::port::InferenceIssued;
use corbits_core::event::shapes::{InferenceOptions, Turn};
use corbits_core::modules::{InvalidModule, ModuleOf, OpName, StateName};
use corbits_core::testing::Scripted;
use corbits_core::{DirectorError, DirectorFn, Draft, LocalRuntime, On, Shaped};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Query {
    text: String,
}

const SEARCH: OpName<Query, Vec<String>> = OpName::new("kb", "search");

/// Takes what the person said into the conversation, and looks it up.
fn hear(run: &mut Draft<'_>, text: String) {
    run.turn(Turn::user(&text, run.now().clone()));
    run.call_op(SEARCH, &Query { text });
}

fn librarian(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    match run.on() {
        On::Started => {
            let question = run.input()?;
            hear(run, question);
        }
        On::Message(said) => hear(run, said.message.content.clone().unwrap_or_default()),
        On::OpReply(found) if found.is(SEARCH) => {
            let passages = found.read(SEARCH)?.join("\n");
            let mut options = InferenceOptions::default();
            options.system_prompt = Some("Answer from the passages you are shown.".into());
            let mut ask = InferenceIssued::new("default".into(), Vec::new());
            ask.options = Some(options);
            ask.turns = Some(vec![Turn::user(passages, run.now().clone())]);
            run.infer(ask);
        }
        On::ModelReply(reply) => run.turn(reply?.turn.clone()),
        _ => {}
    }
    Ok(())
}

fn agent() -> Result<DirectorFn, InvalidModule> {
    let kb = ModuleOf::new(StateName::<()>::new("kb"), 1).op(SEARCH, |(), _| {});
    Ok(DirectorFn::new("librarian", "1", librarian).module(kb.build()?))
}

async fn search(query: Query) -> Result<Vec<String>, String> {
    let found = if query.text.contains("refund") {
        "Refunds take ten days."
    } else {
        "Invoices go out on the first."
    };
    Ok(vec![found.into()])
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Arc::new(Scripted::new(["Ten days.", "On the first."]));
    let runtime = LocalRuntime::builder()
        .inference(model.clone())
        .op(SEARCH, search)
        .build()?;

    let run = runtime.start(&agent()?, "How long is a refund?").await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // Ten days.
    run.send("When are invoices sent?").await?;
    println!("{}", run.settled().await?.reply.unwrap_or_default()); // On the first.

    // What the model read, the second time.
    let read = &model.asked()[1].turns;
    let read: Vec<_> = read.iter().map(Turn::text).collect();
    println!("{}", read.join("\n"));
    // How long is a refund?
    // Ten days.
    // When are invoices sent?
    // Invoices go out on the first.
    Ok(())
}
