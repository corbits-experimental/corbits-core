//! A run that no code fits is not guessed at: it is parked at a gate of its
//! own, with what differs. Here version 2 was deployed without `previous`, while
//! an order of version 1 waited for its clerk. The clerk's answer wakes it, and
//! it is parked. Once a process holds version 1 again, `resume` has the order go
//! back to that and end as it began, with the answer that it was given.
//! `cargo run --example a-parked-run`

use corbits_core::workflow::is_parked_at;
use corbits_core::{tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Stores, Workflow};

const CLERK: &str = "clerk";

/// Sets the goods aside.
#[tool]
fn reserve(item: String) -> String {
    format!("shelf of {item}")
}

async fn order_1(flow: Flow, item: String) -> Result<String, Failure> {
    let shelf = flow.call(reserve { item }).await?;
    flow.ask(Gate::approval(CLERK)).approved().await?;
    Ok(shelf)
}

/// Asks the clerk before it sets the goods aside.
async fn order_2(flow: Flow, item: String) -> Result<String, Failure> {
    flow.ask(Gate::approval(CLERK)).approved().await?;
    flow.call(reserve { item }).await
}

fn version_1() -> Workflow {
    Workflow::new("shop/order", "1", order_1).tool(reserve::tool())
}

fn version_2() -> Workflow {
    Workflow::new("shop/order", "2", order_2).tool(reserve::tool())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let before = LocalRuntime::builder().stores(stores.clone()).build()?;
    let order = before.start(&version_1(), "lamp").run_id("o-7").await?;
    order.gate(CLERK).await?;
    before.shutdown().await;

    // The deploy: nobody kept version 1.
    let after = LocalRuntime::builder().stores(stores.clone());
    let after = after.director(version_2()).build()?;
    let order = after.open("o-7").await?;
    order.answer(CLERK, GateAnswer::approved()).await?;
    let gates = order.settled().await?.gates;
    println!("{}", is_parked_at(&gates[0].gate_id)); // true
    for (run, misfit) in after.misfits().await? {
        println!("{}: {misfit}", run.id());
        // o-7: the workflow no longer comes to step reserve, which the log holds
    }
    after.shutdown().await;

    // The next one: version 1 is held beside version 2, for the runs under it.
    let mended = LocalRuntime::builder()
        .stores(stores)
        .director(version_2())
        .previous(version_1())
        .build()?;
    let order = mended.open("o-7").await?;
    order.resume().await?;
    println!("{}", order.output::<String>().await?); // shelf of lamp
    Ok(())
}
