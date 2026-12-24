//! A document may start a child that its own process does not hold, named by
//! its address: its id, and the pool it runs in. Here one runtime decides the
//! triage and knows of a `reviewer` by name alone; a second one, of the same
//! stores, holds the reviewer and its model, and takes the child. `Runs`
//! waits for both. A runtime takes what it holds in any pool, so here the pool
//! is written down and keeps nobody out. A hub offers a `Worker` only the pools
//! its credential lists.
//! `cargo run --example a-child-in-a-pool`

use corbits_core::document::{run, DocumentBuilder, Registry};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, LocalRuntime, Runs, Stores};

const TRIAGE: DirectorName<String> = DirectorName::new("triage");
const REVIEWER: DirectorName<String> = DirectorName::new("reviewer");

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new(TRIAGE);
    let review = doc.add("review", run(REVIEWER).pool("gpu"));
    doc.output(&review);
    let triage = Registry::new()
        .director_elsewhere(REVIEWER, None)
        .load(&doc.build()?)?;

    let stores = Stores::in_memory();
    let reviewer =
        Agent::new(REVIEWER).system_prompt("Review the change you are given in one line.");
    let _gpu = LocalRuntime::builder()
        .stores(stores.clone())
        .name("gpu")
        .director(reviewer)
        .inference(Scripted::new(["Looks good."]))
        .build()?;
    let _main = LocalRuntime::builder()
        .stores(stores.clone())
        .name("main")
        .director(triage)
        .build()?;

    let runs = Runs::over(stores);
    let run = runs.start(TRIAGE, "Add pools.").await?;
    println!("{}", run.output::<String>().await?); // Looks good.

    let state = run.state().await?;
    let child = state.children.values().next().ok_or("no child")?;
    println!("in pool {:?}", child.pool.as_deref()); // in pool Some("gpu")
    let events = run.child("review").await?.events().await?;
    let last = events.last().ok_or("no event")?;
    println!("{} by {}", last.kind(), last.actor.executor_id); // run.completed by gpu
    Ok(())
}
