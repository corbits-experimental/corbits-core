//! A person approves a tool's call before it runs. `needs_approval` marks the
//! tool, so each call the model makes of it waits at a gate that shows the
//! call. `GateAnswer::approved` has it run. `GateAnswer::denied` does not, and
//! the model is told that it was refused, and why.
//! `cargo run --example needs-approval`

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, GateAnswer, LocalRuntime};

/// Deploys the app to an environment.
#[tool(needs_approval)]
fn deploy(env: String) -> String {
    format!("deployed to {env}")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("deployer")
        .system_prompt("Deploy what you are asked to, where you are asked to.")
        .tool(deploy::tool());

    let model = Scripted::new([
        call_tool("deploy", json!({ "env": "staging" })),
        call_tool("deploy", json!({ "env": "production" })),
        say("Staging is live; production was refused."),
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "Ship it everywhere.").await?;

    let staging = run.gate("deploy").await?;
    let call = staging.call.as_ref().ok_or("it asks about no call")?;
    println!("{} {}", call.name, json!(call.arguments)); // deploy {"env":"staging"}
    run.answer(&staging, GateAnswer::approved()).await?;

    let production = run.gate("deploy").await?;
    let no = GateAnswer::denied("No deploys to production on Fridays.");
    run.answer(&production, no).await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    for result in tool_results(&state) {
        println!("{}", result.text);
    }
    // deployed to staging
    // The request to run deploy was declined: No deploys to production on Fridays.
    println!("{}", report.reply.unwrap_or_default()); // Staging is live; production was refused.
    Ok(())
}
