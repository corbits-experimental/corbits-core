//! An agent opens on `{ content, conversation }`: earlier turns, then what is
//! said now. So a parent may open a child on the conversation another child
//! had, and ask it to carry on. It costs size: the turns are copied into the
//! parent's log and again into the new child's, so sum a long one up.
//! `cargo run --example a-child-reopened-on-earlier-turns`

use corbits_core::event::shapes::Turn;
use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

/// What an agent opens on.
#[derive(Serialize, Deserialize)]
struct Opening {
    content: String,
    conversation: Vec<Turn>,
}

const WRITER: DirectorName<Opening> = DirectorName::new("writer");

async fn write(flow: Flow, opening: Opening) -> Result<String, Failure> {
    flow.child(WRITER, &opening).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let writer =
        Agent::new(WRITER).system_prompt("Write a one-line tagline for what you are asked.");
    let write = Workflow::new("write", "1", write).child(writer);
    let model = Scripted::new(["Boil water with sunshine, anywhere.", "Sun-boiled water."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let opening = Opening {
        content: "A solar kettle.".into(),
        conversation: vec![],
    };
    let run = runtime.start(&write, opening).await?;
    run.ended().await?;
    let earlier = run.child("writer").await?.state().await?.conversation;

    let opening = Opening {
        content: "Make it shorter.".into(),
        conversation: earlier.iter().map(|entry| entry.turn.clone()).collect(),
    };
    let run = runtime.start(&write, opening).await?;
    println!("{}", run.output::<String>().await?); // Sun-boiled water.
    let reopened = run.child("writer").await?.state().await?.conversation;
    let said: Vec<String> = reopened.iter().map(|entry| entry.turn.text()).collect();
    println!("{said:#?}");
    // [
    //     "A solar kettle.",
    //     "Boil water with sunshine, anywhere.",
    //     "Make it shorter.",
    //     "Sun-boiled water.",
    // ]
    Ok(())
}
