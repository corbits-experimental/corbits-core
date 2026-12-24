//! The loop of `02-a-loop` as a document. A document computes nothing, so
//! whether to go on, and what the agent is told next, are Rust functions it
//! names: each is given a `Turn`, one time round. They must be pure, for the
//! log keeps what they answer. `cargo run --example a-loop-document`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use corbits_core::document::{loop_while, DocumentBuilder, FunctionName, Registry, Turn};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, LocalRuntime};

const EDITOR: DirectorName<String> = DirectorName::new("editor");
const TOO_LONG: FunctionName<Turn<String>, bool> = FunctionName::new("too-long");
const SAY_SO: FunctionName<Turn<String>, String> = FunctionName::new("say-so");

fn too_long(turn: Turn<String>) -> bool {
    turn.output.split(' ').count() > 3
}

fn say_so(turn: Turn<String>) -> String {
    format!("Attempt {} was too long: {}", turn.iteration, turn.output)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("shorten");
    let line = doc.add("shorten", loop_while(EDITOR, TOO_LONG, 5).carry(SAY_SO));
    doc.output(&line.output);

    let editor =
        Agent::new(EDITOR).system_prompt("Shorten the tagline you are given. Reply with it alone.");
    let shorten = Registry::new()
        .director(editor)
        .function(TOO_LONG, "1", too_long)
        .function(SAY_SO, "1", say_so)
        .load(&doc.build()?)?;

    let model = Scripted::new([
        "Boil water with sunshine.",
        "Water boiled by sunshine.",
        "Sun-boiled water.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let tagline = "Boil your water with nothing but sunshine.";
    let run = runtime.start(&shorten, tagline).await?;
    println!("{}", run.output::<String>().await?); // Sun-boiled water.
    println!("{} runs", run.state().await?.children.len()); // 3 runs
    Ok(())
}
