//! `08-an-agent-as-a-step` as data. `run` is a step that runs an agent or a
//! workflow, by its `DirectorName`. The document only names them: the
//! registry it is loaded with holds them. With no `output` of its own, a run
//! completes with what every step gave, by the steps' ids.
//! `cargo run --example an-agent-as-a-step-document`

use corbits_core::document::{run, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, DirectorName, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const WRITER: DirectorName<String> = DirectorName::new("writer");
const TRANSLATOR: DirectorName<String> = DirectorName::new("translator");

#[derive(Serialize, Deserialize, Shaped)]
struct Launch {
    product: String,
    month: String,
}

fn tagline() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("tagline");
    let launch: Later<Launch> = doc.input();
    let draft = doc.add("draft", run(WRITER).input(&launch.product));
    doc.add("translate", run(TRANSLATOR).input(&draft));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let write = "Write a one-line tagline for the product you are given.";
    let translate = "Translate the text you are given into French.";
    let tagline = Registry::new()
        .director(Agent::new(WRITER).system_prompt(write))
        .director(Agent::new(TRANSLATOR).system_prompt(translate))
        .load(&tagline()?)?;

    let model = Scripted::new(["Boil water with sunshine.", "L'eau bout au soleil."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let launch = json!({ "product": "a solar kettle", "month": "May" });
    let run = runtime.start(&tagline, launch).await?;
    println!("{}", run.output::<Value>().await?);
    // {"draft":"Boil water with sunshine.","translate":"L'eau bout au soleil."}
    Ok(())
}
