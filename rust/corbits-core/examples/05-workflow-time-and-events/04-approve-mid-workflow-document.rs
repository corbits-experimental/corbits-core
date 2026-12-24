//! The launch of `04-approve-mid-workflow` as a document. It has no step that
//! asks a person: a tool does, by answering `ToolAnswer::ask`, and what the
//! person says is that step's output.
//! `cargo run --example approve-mid-workflow-document`

use corbits_core::document::{call, run, DocumentBuilder, Registry};
use corbits_core::testing::Scripted;
use corbits_core::{json, tool, Agent, DirectorName, GateAnswer, LocalRuntime, ToolAnswer};

const WRITER: DirectorName<String> = DirectorName::new("writer");

/// Asks the editor, who may change the line.
#[tool]
fn ask_editor(tagline: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "tagline": tagline }))
}

/// Publishes a line.
#[tool]
fn publish(line: String) -> String {
    format!("Published: {line}")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("launch");
    let draft = doc.add("draft", run(WRITER));
    let line = doc.add("editor", call!(ask_editor { tagline: draft }));
    let published = doc.add("publish", call!(publish { line: line }));
    doc.output(&published);

    let writer =
        Agent::new(WRITER).system_prompt("Write a one-line tagline for the product you are given.");
    let launch = Registry::new()
        .director(writer)
        .tools([ask_editor::tool(), publish::tool()])
        .load(&doc.build()?)?;

    let model = Scripted::new(["Boil water with sunshine."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&launch, "a solar kettle").await?;
    let gate = run.gate("editor").await?;
    println!("{}", json!(gate.request)); // {"tagline":"Boil water with sunshine."}

    let line = GateAnswer::content("Sunshine boils it.");
    run.answer(&gate, line).await?;
    println!("{}", run.output::<String>().await?); // Published: Sunshine boils it.
    Ok(())
}
