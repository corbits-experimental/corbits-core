//! A run that waits goes on under the code of the day it wakes. `fits` holds a
//! changed workflow against the log of a run, and says whether it could: the
//! steps it begins must be those the log has. What comes after them is free to
//! change. Nothing is run and nothing written, so a test can ask it, as the
//! ones below do. `cargo run --example does-it-fit`

use corbits_core::{tool, Failure, Flow, Gate, GateAnswer, LocalRuntime, Workflow};

const CLERK: &str = "clerk";

/// Sets the goods aside.
#[tool]
fn reserve(item: String) -> String {
    format!("shelf of {item}")
}

/// Tells the customer.
#[tool]
fn notify(text: String) -> String {
    format!("told: {text}")
}

async fn order_1(flow: Flow, item: String) -> Result<String, Failure> {
    let shelf = flow.call(reserve { item }).await?;
    flow.ask(Gate::approval(CLERK)).approved().await?;
    Ok(shelf)
}

/// Tells the customer once the clerk said yes.
async fn order_2(flow: Flow, item: String) -> Result<String, Failure> {
    let shelf = flow.call(reserve { item }).await?;
    flow.ask(Gate::approval(CLERK)).approved().await?;
    let text = format!("yours is on the {shelf}");
    flow.call(notify { text }).await
}

/// Asks the clerk before it sets the goods aside.
async fn order_3(flow: Flow, item: String) -> Result<String, Failure> {
    flow.ask(Gate::approval(CLERK)).approved().await?;
    flow.call(reserve { item }).await
}

fn version_1() -> Workflow {
    Workflow::new("shop/order", "1", order_1).tool(reserve::tool())
}

fn version_2() -> Workflow {
    Workflow::new("shop/order", "2", order_2).tools([reserve::tool(), notify::tool()])
}

fn version_3() -> Workflow {
    Workflow::new("shop/order", "3", order_3).tool(reserve::tool())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&version_1(), "lamp").await?;
    let gate = run.gate(CLERK).await?;

    let state = run.state().await?;
    println!("{:?}", version_2().fits(&state)); // Ok(())
    if let Err(misfit) = version_3().fits(&state) {
        println!("{misfit}"); // the workflow no longer comes to step reserve, which the log holds
    }

    run.answer(&gate, GateAnswer::approved()).await?;
    run.ended().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    /// An order of version 1 that waits for its clerk.
    fn waiting() -> TestRun {
        let mut run = TestRun::start(version_1(), "lamp");
        run.tool_replies(reserve::TOOL, "shelf 1".to_string());
        run
    }

    #[test]
    fn an_order_that_waits_can_go_on_under_version_2() {
        assert_eq!(version_2().fits(waiting().state()), Ok(()));
    }

    #[test]
    fn an_order_that_waits_cannot_go_on_under_version_3() {
        assert!(version_3().fits(waiting().state()).is_err());
    }
}
