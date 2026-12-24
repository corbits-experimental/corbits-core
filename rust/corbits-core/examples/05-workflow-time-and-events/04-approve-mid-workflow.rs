//! A person in the middle of a workflow: `flow.ask` opens a gate, and what
//! they answer is the step's value. `read` takes it as a type, so an editor
//! may change the line and not only approve it.
//! `cargo run --example approve-mid-workflow`

use corbits_core::testing::Scripted;
use corbits_core::{json, tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Workflow};

/// Publishes a line.
#[tool]
fn publish(line: String) -> String {
    format!("Published: {line}")
}

const WRITE: &str = "Write a one-line tagline for the product you are given.";

async fn launch(flow: Flow, product: String) -> Result<String, Failure> {
    let draft = flow.prompt(WRITE, product).await?;
    let editor = Gate::answer("editor").request(json!({ "tagline": draft }));
    let line = flow.ask(editor).read().await?;
    flow.call(publish { line }).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let launch = Workflow::new("launch", "1", launch).tool(publish::tool());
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
