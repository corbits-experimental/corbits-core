//! An agent shortens a tagline until it is short enough. Whether it is, and
//! what it is told next, are Rust functions the document names.
//! `cargo run --example document-loop`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use corbits_core::document::{include_workflow_document, Registry, Turn};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};
use serde_json::Value;

fn too_long(turn: Turn<String>) -> bool {
    turn.output.split(' ').count() > 3
}

fn say_so(turn: Turn<String>) -> String {
    format!("Attempt {} was too long: {}", turn.iteration, turn.output)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let shorten = include_workflow_document!("../documents/loop.json");

    let editor = Agent::new("editor")
        .system_prompt("Shorten the tagline you are given. Reply with it alone.");
    let shorten = Registry::new()
        .director(editor)
        .function("too-long", "1", too_long)
        .function("say-so", "1", say_so)
        .load(&shorten)?;

    let model = Scripted::new([
        "Boil water with sunshine.",
        "Water boiled by sunshine.",
        "Sun-boiled water.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime
        .start(&shorten, "Boil your water with nothing but sunshine.")
        .await?;
    let output: Value = run.output().await?;
    println!("{output:#}");
    // {
    //   "shorten": {
    //     "iterations": 3,
    //     "input": "Attempt 2 was too long: Water boiled by sunshine.",
    //     "output": "Sun-boiled water."
    //   }
    // }
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::document::{loop_while, DocumentBuilder, FunctionName};
    use corbits_core::DirectorName;

    use super::*;

    /// The same document, made by Rust.
    #[test]
    fn a_builder_makes_the_file() {
        const EDITOR: DirectorName<String> = DirectorName::new("editor");
        const TOO_LONG: FunctionName<Turn<String>, bool> = FunctionName::new("too-long");
        const SAY_SO: FunctionName<Turn<String>, String> = FunctionName::new("say-so");

        let mut doc = DocumentBuilder::new("shorten");
        doc.add("shorten", loop_while(EDITOR, TOO_LONG, 5).carry(SAY_SO));

        let file = include_workflow_document!("../documents/loop.json");
        assert_eq!(doc.build().unwrap().as_json(), file.as_json());
    }
}
