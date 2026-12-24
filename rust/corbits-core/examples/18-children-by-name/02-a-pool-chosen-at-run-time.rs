//! Where a child runs may be read from the run's input as the step starts. A
//! pool the document names is fixed, so nobody is asked. One that is read is
//! first asked of the runtime's `Access`, as `director:<name>@<pool>`: it
//! allows the child, has a person decide, or denies it, which fails the step.
//! `.pool(change.region.among(["eu", "us"]))` asks nobody either, and fails
//! for any other. `cargo run --example a-pool-chosen-at-run-time`

use corbits_core::document::{run, DocumentBuilder, Later, Registry};
use corbits_core::ports::driven::{
    Access, AccessDecision, AccessOutput, AccessRequest, PortContext,
};
use corbits_core::testing::Scripted;
use corbits_core::{async_trait, Agent, DirectorName, Failure, GateAnswer, LocalRuntime, Shaped};
use serde::Serialize;

const REVIEWER: DirectorName<String> = DirectorName::new("reviewer");

#[derive(Serialize, Shaped)]
struct Change {
    change: String,
    region: String,
}

struct Regions;

#[async_trait]
impl Access for Regions {
    async fn decide(&self, asks: AccessRequest, _: PortContext) -> Result<AccessOutput, Failure> {
        Ok(match asks.action.as_str() {
            "director:reviewer@eu" => AccessOutput::new(AccessDecision::Allow),
            "director:reviewer@us" => {
                let mut ask = AccessOutput::new(AccessDecision::Ask);
                ask.reason = Some("The change leaves the EU.".into());
                ask
            }
            _ => AccessOutput::new(AccessDecision::Deny),
        })
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("review");
    let change: Later<Change> = doc.input();
    let review = run(REVIEWER).input(&change.change).pool(&change.region);
    let review = doc.add("review", review);
    doc.output(&review);

    let reviewer =
        Agent::new(REVIEWER).system_prompt("Review the change you are given in one line.");
    let review = Registry::new().director(reviewer).load(&doc.build()?)?;
    let runtime = LocalRuntime::builder()
        .access(Regions)
        .inference(Scripted::new(["Looks good.", "Fine for the US."]))
        .build()?;
    let change = |region: &str| Change {
        change: "Add pools.".into(),
        region: region.into(),
    };

    let run = runtime.start(&review, change("eu")).await?;
    println!("{}", run.output::<String>().await?); // Looks good.

    let run = runtime.start(&review, change("us")).await?;
    let gate = run.gate("review").await?;
    println!("{:?}", gate.reason); // Some("The change leaves the EU.")
    run.answer(&gate, GateAnswer::approved()).await?;
    println!("{}", run.output::<String>().await?); // Fine for the US.

    let run = runtime.start(&review, change("ap")).await?;
    println!("{}", run.output::<String>().await.unwrap_err());
    // the run failed: access-denied: step review: access denies director:reviewer@ap
    Ok(())
}
