//! A deploy while runs are still going. A refund waits for a person under
//! version 1 of its workflow when version 2 ships. The new process keeps
//! version 1 as `previous`, so that refund ends as it began, and new ones
//! start on version 2. Were version 1 not kept, version 2 would take the
//! waiting run over, since both begin at the same gate, and tell the customer.
//! `cargo run --example pinning-across-a-deploy`

use corbits_core::director::Director;
use corbits_core::{tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Stores, Workflow};

const CLERK: &str = "clerk";

/// Tells the customer.
#[tool]
fn notify(order: String) -> String {
    format!("told the customer of {order}")
}

async fn refund_1(flow: Flow, order: String) -> Result<String, Failure> {
    flow.ask(Gate::approval(CLERK)).approved().await?;
    Ok(format!("{order} refunded"))
}

async fn refund_2(flow: Flow, order: String) -> Result<String, Failure> {
    flow.ask(Gate::approval(CLERK)).approved().await?;
    let notify = notify {
        order: order.clone(),
    };
    let told = flow.call(notify).await?;
    Ok(format!("{order} refunded, {told}"))
}

fn version_1() -> Workflow {
    Workflow::new("shop/refund", "1", refund_1)
}

fn version_2() -> Workflow {
    Workflow::new("shop/refund", "2", refund_2).tool(notify::tool())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Both processes have these, as they would a database.
    let stores = Stores::in_memory();

    let before = LocalRuntime::builder().stores(stores.clone()).build()?;
    let run = before.start(&version_1(), "order 7").run_id("r-7").await?;
    run.settled().await?;
    before.shutdown().await; // the deploy

    let after = LocalRuntime::builder()
        .stores(stores)
        .director(version_2())
        .previous(version_1())
        .build()?;
    let old = after.open("r-7").await?;
    // It is known to wait, so the gate's name will do.
    old.answer(CLERK, GateAnswer::approved()).await?;
    println!("{}", old.output::<String>().await?); // order 7 refunded

    let new = after.start(&version_2(), "order 8").await?;
    let gate = new.gate(CLERK).await?;
    new.answer(&gate, GateAnswer::approved()).await?;
    println!("{}", new.output::<String>().await?); // order 8 refunded, told the customer of order 8

    let state = old.state().await?;
    let decided_by = state.status.director_hash.as_deref();
    println!("{}", decided_by == Some(version_1().hash())); // true
    Ok(())
}
