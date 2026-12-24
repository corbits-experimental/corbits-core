//! A workflow is a child as readily as an agent is. Here a gate opens two
//! levels down, in the agent of the inner workflow. The outer run holds no
//! gate of its own, but `settled` lists every gate below it, and answering one
//! needs no more than the outer run. `cargo run --example workflow-of-workflows`

use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{
    json, tool, Agent, DirectorName, Failure, Flow, GateAnswer, LocalRuntime, ToolAnswer, Workflow,
};

const PRICING: DirectorName<String> = DirectorName::new("pricing");
const PRICER: DirectorName<String> = DirectorName::new("pricer");

/// Ask a person what to charge.
#[tool]
fn ask_price() -> ToolAnswer {
    ToolAnswer::ask("What should the kettle cost?")
}

async fn pricing(flow: Flow, product: String) -> Result<String, Failure> {
    flow.child(PRICER, &product).await
}

async fn launch(flow: Flow, product: String) -> Result<String, Failure> {
    let price = flow.child(PRICING, &product).await?;
    Ok(format!("On sale: {price}"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pricer = Agent::new(PRICER)
        .system_prompt("Price the product you are given. Ask a person.")
        .tool(ask_price::tool());
    let pricing = Workflow::new(PRICING, "1", pricing).child(pricer);
    let launch = Workflow::new("launch", "1", launch).child(pricing);

    let model = Scripted::new([call_tool("ask_price", ()), say("49 EUR.")]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&launch, "a solar kettle").await?;
    let gate = run.gate("ask_price").await?;
    println!("{}", run.state().await?.gates.len()); // 0

    println!("{}: {}", gate.director_ref, json!(gate.request)); // pricer: "What should the kettle cost?"
    run.answer(&gate, GateAnswer::content("49 EUR")).await?;
    println!("{}", run.output::<String>().await?); // On sale: 49 EUR.
    Ok(())
}
