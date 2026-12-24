//! A model that calls on another agent. An `Agent` starts no run of its own, but
//! a tool's function can: it is given the `Runs` of the stores, starts one, and
//! answers with what that completed with. A workflow is called on the same way.
//! The run is no child of the lead's: a cancel of the lead does not reach it, and
//! the lead is at work until it is over, where a workflow that has a child rests.
//! `cargo run --example an-agent-as-a-tool`

use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{json, tool, Agent, DirectorName, LocalRuntime, Runs, RuntimeError, Stores};

const REVIEWER: DirectorName<String, String> = DirectorName::new("reviewer");

/// Has a colleague review a change.
#[tool]
async fn review(
    #[with] runs: Runs,
    /// The change, in a line.
    change: String,
) -> Result<String, RuntimeError> {
    runs.start(REVIEWER, &change).await?.output().await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let reviewer = Agent::new(REVIEWER).system_prompt("Review the change in one line.");
    let lead = Agent::new("lead")
        .system_prompt("Have changes reviewed, and say what came of it.")
        .tool(review::tool(Runs::over(stores.clone())));

    // One model answers both, in the order they ask.
    let model = Scripted::new([
        call_tool("review", json!({ "change": "Add pools." })),
        say("It needs a migration."),
        say("The review says that it needs a migration."),
    ]);
    let runtime = LocalRuntime::builder()
        .stores(stores)
        .director(reviewer)
        .inference(model)
        .build()?;

    let run = runtime.start(&lead, "Review: add pools.").await?;
    println!("{}", run.output::<String>().await?); // The review says that it needs a migration.
    Ok(())
}
