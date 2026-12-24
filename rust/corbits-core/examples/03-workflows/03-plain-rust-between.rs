//! What needs only what the function holds is no step: count words, compare
//! or format as in any `async fn`. It is not in the log, and is done again
//! whenever the function is run again, so it must give the same each time: no
//! clock, no random number. What a later step is told of it, the log has as
//! that step's input. `cargo run --example plain-rust-between`

use corbits_core::testing::Scripted;
use corbits_core::{Failure, Flow, LocalRuntime, Workflow};

async fn tagline(flow: Flow, product: String) -> Result<String, Failure> {
    let write = "Write a one-line tagline for the product you are given.";
    let tagline = flow.prompt(write, product).await?;

    let words = tagline.split_whitespace().count();

    let judge = "Say whether the tagline you are given is short enough.";
    let verdict = flow
        .prompt(judge, format!("{tagline} ({words} words)"))
        .await?;
    Ok(format!("{tagline} {verdict}"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new(["Boil water with sunshine.", "Short enough."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let tagline = Workflow::new("tagline", "1", tagline);

    let run = runtime.start(&tagline, "a solar kettle").await?;
    println!("{}", run.output::<String>().await?); // Boil water with sunshine. Short enough.

    // Two steps, and none for the count.
    let steps = run.state().await?.steps;
    println!("{:?}", steps.keys().collect::<Vec<_>>()); // ["prompt", "prompt-2"]
    Ok(())
}
