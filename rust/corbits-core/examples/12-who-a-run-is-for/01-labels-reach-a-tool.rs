//! A run records who started it and what it is for, its principal and its
//! labels. Its node hands both to every run it starts and to every call of a
//! port. So a tool that takes a `ToolUse` can limit what it does by them, and
//! no model passes them along, or could change them.
//! `cargo run --example labels-reach-a-tool`

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, LocalRuntime, Principal, ToolUse};

/// Says whom this run is for.
#[tool]
fn who_asked(tool_use: ToolUse) -> String {
    let context = &tool_use.context;
    let who = context.principal.as_deref().unwrap_or("nobody");
    let labels = context.labels.as_ref();
    let team = labels.and_then(|labels| labels.get("team"));
    format!("{who} for {}", team.map_or("no team", |team| team))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("concierge")
        .system_prompt("Find out whom you work for.")
        .tool(who_asked::tool());

    let model = Scripted::new([call_tool("who_asked", ()), say("Done.")]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime
        .start(&agent, "Who is this for?")
        .run_id("visit-1")
        .principal(Principal::new("user:ana")?)
        .label("team", "billing")
        .await?;
    let report = run.ended().await?;

    let state = run.state().await?;
    println!("{}", tool_results(&state)[0].text); // user:ana for billing
    println!("{}", report.reply.unwrap_or_default()); // Done.

    // The node adds `run.root`, the run's own id, which the runs it starts inherit.
    println!("{}", json!(state.status.labels)); // {"run.root":"visit-1","team":"billing"}
    Ok(())
}
