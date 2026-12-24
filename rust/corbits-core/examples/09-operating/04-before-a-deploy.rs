//! `misfits`, asked before a deploy: which of the runs that are live could not go
//! on with the new version, and why. The program that asks holds the new version
//! and the stores, and changes nothing. Where it names one, keep the old version
//! as `previous`, as `06-workflow-versions/02-pinning-across-a-deploy` does, or
//! wait until that run ended. `cargo run --example before-a-deploy`

use corbits_core::{tool, Failure, Flow, Gate, LocalRuntime, Runs, Stores, Workflow};

/// Sets the goods aside.
#[tool]
fn reserve(item: String) -> String {
    format!("shelf of {item}")
}

async fn order_1(flow: Flow, item: String) -> Result<String, Failure> {
    if item == "yacht" {
        flow.ask(Gate::approval("director")).approved().await?;
    }
    let shelf = flow.call(reserve { item }).await?;
    flow.ask(Gate::approval("clerk")).approved().await?;
    Ok(shelf)
}

/// Asks nobody about a yacht any more.
async fn order_2(flow: Flow, item: String) -> Result<String, Failure> {
    let shelf = flow.call(reserve { item }).await?;
    flow.ask(Gate::approval("clerk")).approved().await?;
    Ok(shelf)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let version_1 = Workflow::new("shop/order", "1", order_1).tool(reserve::tool());
    let _worker = LocalRuntime::builder()
        .stores(stores.clone())
        .director(version_1)
        .build()?;

    let runs = Runs::over(stores);
    for (item, run_id) in [("lamp", "o-1"), ("yacht", "o-2")] {
        let run = runs.start("shop/order", item).run_id(run_id).await?;
        run.settled().await?;
    }

    // The command that is run before version 2 is deployed.
    let version_2 = Workflow::new("shop/order", "2", order_2).tool(reserve::tool());
    let misfits = runs.misfits(&version_2).await?;
    for (run, misfit) in &misfits {
        println!("{}: {misfit}", run.id());
        // o-2: the workflow now begins step reserve where the log has step director
    }
    println!("{} of {}", misfits.len(), runs.live().await?.len()); // 1 of 2
    Ok(())
}
