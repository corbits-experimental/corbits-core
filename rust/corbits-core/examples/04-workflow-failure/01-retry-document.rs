//! `01-retry` as data. `retry` tries a step again, and `on_failure` names the
//! step that stands in once the last try failed, and runs only then. The run
//! goes on, and `or` reads whichever of the two gave a rate.
//! `cargo run --example retry-document`

use std::time::Duration;

use corbits_core::document::{call, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::{json, tool, Failure, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Asked {
    pair: String,
}

/// Asks the exchange for a rate.
#[tool]
fn live_rate(pair: String) -> Result<String, Failure> {
    let why = format!("nobody answers for {pair}");
    Err(Failure::new("down", why))
}

/// The rate as it was at the end of yesterday.
#[tool]
fn cached_rate(pair: String) -> String {
    format!("1.08 {pair}, yesterday")
}

fn rate() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("rate");
    let asked: Later<Asked> = doc.input();

    let live = call!(live_rate { pair: asked.pair })
        .retry(3, Duration::from_millis(10))
        .on_failure("cached");
    let live = doc.add("live", live);
    let cached = doc.add("cached", call!(cached_rate { pair: asked.pair }));

    doc.output(live.or(&cached));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let rate = Registry::new()
        .tools([live_rate::tool(), cached_rate::tool()])
        .load(&rate()?)?;
    let runtime = LocalRuntime::builder().build()?;

    let run = runtime.start(&rate, json!({ "pair": "EUR/USD" })).await?;
    println!("{}", run.output::<String>().await?); // 1.08 EUR/USD, yesterday

    let state = run.state().await?;
    let live = &state.steps["live"];
    println!("{} after {}", live.phase.as_str(), live.attempt); // routed after 3
    let why = live.error.as_ref().map(ToString::to_string);
    println!("{}", why.unwrap_or_default());
    // tool-error: step live: tool live_rate answered with an error: nobody answers for EUR/USD
    Ok(())
}
