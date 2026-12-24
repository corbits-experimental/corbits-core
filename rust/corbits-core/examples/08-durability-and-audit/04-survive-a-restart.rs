//! A run outlives the process that ran it. The first runtime stops while a
//! tool still works, and a second one over the same `Stores` goes on with the
//! run. Nobody knows what became of the call that was cut off, so it is not
//! made again: the model is told, and carries on. The stores here are in
//! memory, so both runtimes are in one process: ones that outlive it are yours
//! to write. `cargo run --example survive-a-restart`

use std::future::pending;
use std::sync::Arc;

use corbits_core::readers::tool_results;
use corbits_core::testing::{call_tool, Scripted};
use corbits_core::{tool, Agent, LocalRuntime, Stores};
use tokio::sync::Notify;

/// Backs up the database.
#[tool]
async fn backup(#[with] begun: Arc<Notify>) -> String {
    begun.notify_one();
    pending().await // The process ends during it.
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let begun = Arc::new(Notify::new());
    let agent = Agent::new("operator")
        .system_prompt("Back up the database when asked.")
        .tool(backup::tool(begun.clone()));
    let stores = Stores::in_memory();

    let first = LocalRuntime::builder()
        .stores(stores.clone())
        .inference(Scripted::new([call_tool("backup", ())]))
        .build()?;
    let run = first.start(&agent, "Back up now.").await?;
    begun.notified().await;
    println!("{:?}", run.report().await?.status); // Running
    let run_id = run.id().clone();
    first.shutdown().await;

    // It did not start the run, so it is given the agent to go on with.
    let second = LocalRuntime::builder()
        .stores(stores)
        .director(agent)
        .inference(Scripted::new(["It was interrupted. Shall I try again?"]))
        .build()?;
    let run = second.open(&run_id).await?;
    let report = run.ended().await?;
    println!("{:?}", report.status); // Completed
    println!("{}", tool_results(&run.state().await?)[0].text);
    // backup failed: intent.tools.run was in flight when its executor stopped
    println!("{}", report.reply.unwrap_or_default()); // It was interrupted. Shall I try again?
    Ok(())
}
