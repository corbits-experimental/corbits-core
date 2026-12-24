//! `standing` says where a run is, for whoever looks after it: at which step, for
//! what it waits and since when, who works on it, and why it failed. It reads the
//! log and the lease alone, so it knows the runs of any director, and needs none
//! of their code. Its fields say the same to a program. The time is tokio's,
//! paused, so that the hour is over at once. `cargo run --example standing`
//!
//! It prints:
//!
//! ```text
//! o-1  shop/order  running for 1 h 5 min
//!   waits at clerk, for a person, 1 h 5 min
//! o-2  shop/order  running for 1 h 5 min
//!   waits at charge, attempt 2, for 2026-03-02T11:00:00.005Z, 1 h 5 min; before: card-busy: try later
//! o-3  shop/order  failed after 0 s
//!   failed at step charge: card-declined: over the limit
//! o-4  shop/refund  not taken: no worker has had it for 1 h 5 min
//! ```

use std::time::Duration;

use corbits_core::testing::tokio_clock;
use corbits_core::{tool, Failure, Flow, Gate, LocalRuntime, Runs, Stores, Workflow};
use tokio::time::sleep;

const HOUR: Duration = Duration::from_secs(60 * 60);

/// Charges the card.
#[tool]
fn charge(cents: u32) -> Result<String, Failure> {
    match cents {
        0..=100 => Ok("ch_1".into()),
        101..=1_000 => Err(Failure::new("card-busy", "try later").with_retryable(true)),
        _ => {
            let declined = Failure::new("card-declined", "over the limit");
            Err(declined.with_retryable(false))
        }
    }
}

async fn order(flow: Flow, cents: u32) -> Result<(), Failure> {
    flow.call(charge { cents }).retry(3, 2 * HOUR).await?;
    flow.ask(Gate::approval("clerk")).approved().await?;
    Ok(())
}

#[tokio::main(flavor = "current_thread", start_paused = true)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    let orders = Workflow::new("shop/order", "1", order).tool(charge::tool());
    let _worker = LocalRuntime::builder()
        .stores(stores.clone())
        .clock(clock)
        .director(orders)
        .build()?;

    let runs = Runs::over(stores);
    runs.start("shop/order", &100).run_id("o-1").await?;
    runs.start("shop/order", &900).run_id("o-2").await?;
    runs.start("shop/order", &90_000).run_id("o-3").await?;
    runs.start("shop/refund", &100).run_id("o-4").await?; // No worker holds it.

    sleep(Duration::from_secs(65 * 60 + 1)).await;
    for run_id in ["o-1", "o-2", "o-3", "o-4"] {
        println!("{}", runs.open(run_id).await?.standing().await?);
    }
    Ok(())
}
