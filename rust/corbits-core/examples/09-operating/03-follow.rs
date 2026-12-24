//! `follow` gives a run's events as they come, whichever process writes them, to
//! a page that shows its progress or a log that is kept elsewhere. Whoever was
//! cut off goes on after the `seq` of the last event it had: each is told once,
//! and none is missed. After the run's last event there is no more.
//! `cargo run --example follow`
//!
//! It prints:
//!
//! ```text
//! 1 run.started shop/order
//! 2 director.resolved shop/order
//! 3 step.started reserve
//! -- again, after 3
//! 4 intent.tools.run reserve-1, tool reserve
//! 5 outcome.tools.run reserve-1
//! 6 step.completed reserve
//! 7 run.completed
//! ```

use corbits_core::{tool, Failure, Flow, LocalRuntime, Runs, Stores, Workflow};

/// Sets the goods aside.
#[tool]
fn reserve(item: String) -> String {
    format!("shelf of {item}")
}

async fn order(flow: Flow, item: String) -> Result<String, Failure> {
    flow.call(reserve { item }).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let _worker = LocalRuntime::builder()
        .stores(stores.clone())
        .director(Workflow::new("shop/order", "1", order).tool(reserve::tool()))
        .build()?;

    let runs = Runs::over(stores);
    let run = runs.start("shop/order", "lamp").run_id("o-1").await?;
    let mut had = 0;
    let mut news = run.follow(had);
    while let Some(event) = news.next().await? {
        println!("{event}");
        had = event.seq;
        if had == 3 {
            break; // The reader's connection is lost.
        }
    }

    println!("-- again, after {had}");
    let mut news = runs.open("o-1").await?.follow(had);
    while let Some(event) = news.next().await? {
        println!("{event}");
    }
    Ok(())
}
