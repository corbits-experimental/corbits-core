//! A tool whose function answers an `Err` does not fail the run. What the
//! error says becomes the result of that call, marked as an error, and the
//! model decides what to do next: here the live rate fails, so it asks for
//! yesterday's. `cargo run --example a-tool-fails`

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{tool, Agent, LocalRuntime};

/// The EUR to USD rate now.
#[tool]
fn live_rate() -> Result<f64, String> {
    Err("rates service is down".into())
}

/// Yesterday's EUR to USD rate.
#[tool]
fn cached_rate() -> f64 {
    1.08
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("converter")
        .system_prompt("Convert euros to dollars. Prefer the live rate.")
        .tool(live_rate::tool())
        .tool(cached_rate::tool());

    let model = Scripted::new([
        call_tool("live_rate", ()),
        call_tool("cached_rate", ()),
        say("About 108 USD, at yesterday's rate."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "What is 100 EUR in USD?").await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    for result in tool_results(&state) {
        println!("{} {} {}", result.name, result.is_error, result.text);
    }
    // live_rate true rates service is down
    // cached_rate false 1.08
    println!("{}", report.reply.unwrap_or_default()); // About 108 USD, at yesterday's rate.
    Ok(())
}
