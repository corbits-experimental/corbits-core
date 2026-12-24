//! `schedule_to_start` bounds how long a child may wait for someone to take
//! it. Here nobody holds a `reviewer`, so the child fails once 200 ms are over
//! and the workflow with it, where it would wait for ever.
//! `cargo run --example a-start-deadline`

use std::time::Duration;

use corbits_core::document::{run, DocumentBuilder, Registry};
use corbits_core::{DirectorName, LocalRuntime, Runs, Stores};

const TRIAGE: DirectorName<String> = DirectorName::new("triage");
const REVIEWER: DirectorName<String> = DirectorName::new("reviewer");

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new(TRIAGE);
    let soon = Duration::from_millis(200);
    let review = run(REVIEWER).pool("gpu").schedule_to_start(soon);
    doc.add("review", review);
    let triage = Registry::new()
        .director_elsewhere(REVIEWER, None)
        .load(&doc.build()?)?;

    let stores = Stores::in_memory();
    let _main = LocalRuntime::builder()
        .stores(stores.clone())
        .director(triage)
        .build()?;

    let run = Runs::over(stores).start(TRIAGE, "Add pools.").await?;
    let report = run.ended().await?;
    println!("{:?}", report.status); // Failed
    let state = run.state().await?;
    let child = state.children.values().next().ok_or("no child")?;
    let why = child.error.as_ref().and_then(|why| why.code());
    println!("{why:?}"); // Some("schedule-to-start-exceeded")

    // The run's own error does not say it: a document hands on its child's
    // code, and this one is the node's alone to give.
    println!("{}", report.error.ok_or("no error")?);
    // invalid-commands: fail with code schedule-to-start-exceeded, which the node gives
    Ok(())
}
