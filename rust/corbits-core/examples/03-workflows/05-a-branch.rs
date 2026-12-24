//! A branch is an `if` whose two arms do different steps and give the same
//! type, so what comes after need not know which was taken. A small refund is
//! paid at once here, and a model looks at a large one.
//! `cargo run --example a-branch`

use corbits_core::testing::Scripted;
use corbits_core::{json, tool, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

const PAID_UNSEEN: u32 = 50;

#[derive(Serialize, Deserialize)]
struct Claim {
    order: String,
    euros: u32,
}

/// Pays an order back.
#[tool]
fn refund(order: String, euros: u32) -> String {
    format!("Refunded {euros} for {order}.")
}

async fn refunds(flow: Flow, claim: Claim) -> Result<String, Failure> {
    let outcome = if claim.euros <= PAID_UNSEEN {
        let Claim { order, euros } = claim;
        flow.call(refund { order, euros }).await?
    } else {
        let decide = "Decide whether the refund you are given should be paid.";
        let verdict = flow.prompt(decide, json!(claim).to_string()).await?;
        format!("Reviewed: {verdict}")
    };
    Ok(format!("Dear customer: {outcome}"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let refunds = Workflow::new("refunds", "1", refunds).tool(refund::tool());
    let model = Scripted::new(["Pay it: the kettle arrived broken."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let small = Claim {
        order: "A-1".into(),
        euros: 20,
    };
    let run = runtime.start(&refunds, small).await?;
    println!("{}", run.output::<String>().await?); // Dear customer: Refunded 20 for A-1.

    let large = Claim {
        order: "A-2".into(),
        euros: 500,
    };
    let run = runtime.start(&refunds, large).await?;
    println!("{}", run.output::<String>().await?);
    // Dear customer: Reviewed: Pay it: the kettle arrived broken.
    Ok(())
}
