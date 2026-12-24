//! The workflows of `05-workflow-of-workflows` as documents. `run` names a
//! document as it names an agent, by its id, and the registry of the outer one
//! holds the inner one, loaded.
//! `cargo run --example workflow-of-workflows-document`

use corbits_core::document::{run, DocumentBuilder, Registry};
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, DirectorName, GateAnswer, LocalRuntime, ToolAnswer};

const PRICING: DirectorName<String> = DirectorName::new("pricing");
const PRICER: DirectorName<String> = DirectorName::new("pricer");

/// Ask a person what to charge.
#[tool]
fn ask_price() -> ToolAnswer {
    ToolAnswer::ask("What should the kettle cost?")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut pricing = DocumentBuilder::new(PRICING);
    let price = pricing.add("price", run(PRICER));
    pricing.output(&price);

    let mut launch = DocumentBuilder::new("launch");
    let price = launch.add("pricing", run(PRICING));
    launch.output(&price);

    let pricer = Agent::new(PRICER)
        .system_prompt("Price the product you are given. Ask a person.")
        .tool(ask_price::tool());
    let pricing = Registry::new().director(pricer).load(&pricing.build()?)?;
    let launch = Registry::new().director(pricing).load(&launch.build()?)?;

    let model = Scripted::new([call_tool("ask_price", ()), say("49 EUR.")]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&launch, "a solar kettle").await?;
    let gate = run.gate("ask_price").await?;
    println!("{}", run.state().await?.gates.len()); // 0

    println!("{}: {}", gate.director_ref, json!(gate.request)); // pricer: "What should the kettle cost?"
    run.answer(&gate, GateAnswer::content("49 EUR")).await?;
    println!("{}", run.output::<String>().await?); // 49 EUR.
    Ok(())
}
