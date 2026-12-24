//! Stopping a run while a tool is still at work. `follow` gives the run's
//! events as they come, so the caller can act as soon as the tool's call
//! starts. `cancel` ends the run as cancelled and records the reason. It also
//! breaks off the work under way: the `signal` in the tool's `ToolUse` is
//! cancelled, so a long job can stop early. `cargo run --example cancel`
//!
//! It prints:
//!
//! ```text
//! the report is given up
//! Cancelled: Not needed any more.
//! ```

use corbits_core::testing::{call_tool, Scripted};
use corbits_core::{tool, Agent, LocalRuntime, ToolUse};

/// Builds the yearly report. Takes a while.
#[tool]
async fn build_report(tool_use: ToolUse) -> &'static str {
    tool_use.context.signal.cancelled().await;
    println!("the report is given up");
    "stopped"
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("reporter")
        .system_prompt("Build the report the user asks for.")
        .tool(build_report::tool());

    let model = Scripted::new([call_tool("build_report", ())]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "The 2026 report, please.").await?;

    let mut events = run.follow(0);
    while let Some(event) = events.next().await? {
        if event.kind() == "intent.tools.run" {
            run.cancel("Not needed any more.").await?;
        }
    }
    let report = run.ended().await?;

    let state = run.state().await?;
    let asked = state.status.cancel_requested.as_ref();
    let reason = &asked.ok_or("nobody asked")?.reason;
    println!("{:?}: {reason}", report.status);
    Ok(())
}
