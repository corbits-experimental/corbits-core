//! The notices of `03-one-step-per-item` as a document: `map` makes a step of
//! each item, named for its place in the list, `concurrency` says how many run
//! at once, and `tolerate` how many may fail, each of which gives none.
//! `cargo run --example one-step-per-item-document`

use corbits_core::document::{map, tool, DocumentBuilder, Later, Registry};
use corbits_core::{tool, LocalRuntime};

/// Sends the notice by one channel.
#[tool]
fn send(input: String) -> Result<String, String> {
    if input == "fax" {
        return Err("no fax line".into());
    }
    Ok(format!("sent by {input}"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("notify");
    let channels: Later<Vec<String>> = doc.input();
    // An item that is no object reaches the tool as its `input`.
    let each = map(tool(send::TOOL)).input(&channels);
    let told = doc.add("notify", each.concurrency(2).tolerate(1));
    doc.output(&told);

    let notify = Registry::new().tool(send::tool()).load(&doc.build()?)?;
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&notify, ["email", "fax", "sms"]).await?;
    let told: Vec<Option<String>> = run.output().await?;
    println!("{told:?}"); // [Some("sent by email"), None, Some("sent by sms")]

    let steps = run.state().await?.steps;
    let steps = steps
        .iter()
        .map(|(id, step)| format!("{id} {}", step.phase.as_str()));
    println!("{:?}", steps.collect::<Vec<_>>());
    // ["notify completed", "notify-0 completed", "notify-1 failed", "notify-2 completed"]
    Ok(())
}
