//! `05-a-branch` as data. A `compute` step decides, and a `when` at the head
//! of each arm reads that. The arm not taken is skipped, and with it each step
//! that reads what it gives. Where the arms meet, `or` reads whichever ran.
//! `cargo run --example a-branch-document`

use corbits_core::document::{
    call, compute, run, DocumentBuilder, FunctionName, InvalidDocument, Later, Registry,
};
use corbits_core::testing::Scripted;
use corbits_core::{tool, Agent, DirectorName, LocalRuntime, Run, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const REVIEWER: DirectorName<Claim> = DirectorName::new("reviewer");
const IS_SMALL: FunctionName<Claim, bool> = FunctionName::new("is-small");
const REVIEWED: FunctionName<String, String> = FunctionName::new("reviewed");
const REPLY: FunctionName<String, String> = FunctionName::new("reply");

const PAID_UNSEEN: u32 = 50;

#[derive(Serialize, Deserialize, Shaped)]
struct Claim {
    order: String,
    euros: u32,
}

/// Pays an order back.
#[tool]
fn refund(order: String, euros: u32) -> String {
    format!("Refunded {euros} for {order}.")
}

fn refunds() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("refunds");
    let claim: Later<Claim> = doc.input();
    let is_small = doc.add("is-small", compute(IS_SMALL).input(&claim));

    let pay = call!(refund {
        order: claim.order,
        euros: claim.euros,
    });
    let paid = doc.add("pay", pay.when(&is_small));

    let review = run(REVIEWER).input(&claim).when(is_small.not());
    let verdict = doc.add("review", review);
    let reviewed = doc.add("reviewed", compute(REVIEWED).input(&verdict));

    let reply = compute(REPLY).input(paid.or(&reviewed));
    let reply = doc.add("reply", reply);
    doc.output(reply);
    doc.build()
}

/// Each step and where it stands, by its id.
async fn phases(run: &Run) -> Result<String, Box<dyn std::error::Error>> {
    let state = run.state().await?;
    let steps = state.steps.values();
    let steps = steps.map(|step| format!("{} {}", step.step_id, step.phase.as_str()));
    Ok(steps.collect::<Vec<_>>().join(", "))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let decide = "Decide whether the refund you are given should be paid.";
    let refunds = Registry::new()
        .director(Agent::new(REVIEWER).system_prompt(decide))
        .tool(refund::tool())
        .function(IS_SMALL, "1", |claim: Claim| claim.euros <= PAID_UNSEEN)
        .function(REVIEWED, "1", |verdict: String| {
            format!("Reviewed: {verdict}")
        })
        .function(REPLY, "1", |outcome: String| {
            format!("Dear customer: {outcome}")
        })
        .load(&refunds()?)?;
    let model = Scripted::new(["Pay it: the kettle arrived broken."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let small = Claim {
        order: "A-1".into(),
        euros: 20,
    };
    let run = runtime.start(&refunds, small).await?;
    println!("{}", run.output::<String>().await?); // Dear customer: Refunded 20 for A-1.
    println!("{}", phases(&run).await?);
    // is-small completed, pay completed, reply completed, review skipped, reviewed skipped

    let large = Claim {
        order: "A-2".into(),
        euros: 500,
    };
    let run = runtime.start(&refunds, large).await?;
    println!("{}", run.output::<String>().await?);
    // Dear customer: Reviewed: Pay it: the kettle arrived broken.
    println!("{}", phases(&run).await?);
    // is-small completed, pay skipped, reply completed, review completed, reviewed completed
    Ok(())
}
