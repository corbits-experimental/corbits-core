//! When a call runs out of time, nobody knows whether it was done. `retry`
//! alone leaves it at that, for a second charge may be one too many.
//! `idempotent` says that a repeat does no harm, as here, where the bank knows
//! a repeat by the order's id: then the call is made again. A call whose
//! process died is told apart the same way. `cargo run --example idempotent`
//!
//! It prints:
//!
//! ```text
//! the bank charges for A-1, and is slow to say so
//! the run failed: timeout: charge took too long
//! the bank charges for A-2, and is slow to say so
//! the bank knows A-2 already
//! R-A-2
//! ```

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

type Bank = Arc<Mutex<HashSet<String>>>;

/// Charges for an order, once however often it is asked to.
#[tool]
async fn charge(#[with] bank: Bank, order: String) -> String {
    let is_new = bank.lock().unwrap().insert(order.clone());
    if is_new {
        println!("the bank charges for {order}, and is slow to say so");
        tokio::time::sleep(Duration::from_secs(1)).await;
    } else {
        println!("the bank knows {order} already");
    }
    format!("R-{order}")
}

const LIMIT: Duration = Duration::from_millis(200);
const WAIT: Duration = Duration::from_millis(10);

async fn careful(flow: Flow, order: String) -> Result<String, Failure> {
    let charge = flow.call(charge { order });
    charge.timeout(LIMIT).retry(3, WAIT).await
}

async fn sure(flow: Flow, order: String) -> Result<String, Failure> {
    let charge = flow.call(charge { order }).idempotent();
    charge.timeout(LIMIT).retry(3, WAIT).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bank = Bank::default();
    let careful = Workflow::new("careful", "1", careful).tool(charge::tool(bank.clone()));
    let sure = Workflow::new("sure", "1", sure).tool(charge::tool(bank));
    let runtime = LocalRuntime::builder().build()?;

    let run = runtime.start(&careful, "A-1").await?;
    println!("{}", run.output::<String>().await.unwrap_err());

    let run = runtime.start(&sure, "A-2").await?;
    println!("{}", run.output::<String>().await?);
    Ok(())
}
