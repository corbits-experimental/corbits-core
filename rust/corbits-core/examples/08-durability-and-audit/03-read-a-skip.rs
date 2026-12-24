//! What a run did not do is in its log too. A step whose `when` was false is
//! skipped, and so is each step that waited for it: `by` names the step that
//! left it nothing to run on. A reader learns both from the events, with none
//! of the workflow's code. `cargo run --example read-a-skip`
//!
//! It prints:
//!
//! ```text
//! check Completed
//! notify Skipped
//! review Skipped
//! ship Completed
//! review was skipped
//! notify was skipped, because of review
//! ```

use corbits_core::document::{compute, DocumentBuilder, FunctionName, Registry};
use corbits_core::event::{Decision, Event, Payload};
use corbits_core::state::fold;
use corbits_core::{json, LocalRuntime};
use serde_json::Value;

const IS_LARGE: FunctionName<Value, bool> = FunctionName::new("is-large");
const SAY: FunctionName<String, String> = FunctionName::new("say");

/// The log of an order of 20, too small to be reviewed.
async fn log() -> Result<Vec<Event>, Box<dyn std::error::Error>> {
    let mut doc = DocumentBuilder::new("order");
    let order = doc.input::<Value>();
    let check = doc.add("check", compute(IS_LARGE).input(order));
    let review = compute(SAY).input("looked at").when(&check);
    let review = doc.add("review", review);
    doc.add("notify", compute(SAY).input("told").after(&review));
    doc.add("ship", compute(SAY).input("shipped").after(&check));

    let order = Registry::new()
        .function(IS_LARGE, "1", |order: Value| {
            order["amount"].as_u64() > Some(100)
        })
        .function(SAY, "1", |text: String| text)
        .load(&doc.build()?)?;
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&order, json!({ "amount": 20 })).await?;
    run.ended().await?;
    Ok(run.events().await?)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // From here on, the code has the events and nothing else.
    let events = log().await?;

    let state = fold(&events, None);
    for step in state.steps.values() {
        println!("{} {:?}", step.step_id, step.phase);
    }
    for event in &events {
        if let Payload::Decision(Decision::StepSkipped(skipped)) = &event.payload {
            match &skipped.by {
                Some(by) => println!("{} was skipped, because of {by}", skipped.step_id),
                None => println!("{} was skipped", skipped.step_id),
            }
        }
    }
    Ok(())
}
