//! `02-a-prompt` as data. A document asks a model by running an agent, whose
//! reply is text. A function of the registry reads that as a type, and later
//! steps read the fields of what it answers. A reply it cannot read fails the
//! step, and nobody asks again. `cargo run --example a-prompt-document`

#![allow(clippy::needless_pass_by_value)] // A document's function owns its input.

use corbits_core::document::{
    call, compute, later, run, DocumentBuilder, FunctionName, InvalidDocument, Later, Registry,
};
use corbits_core::testing::Scripted;
use corbits_core::{tool, Agent, DirectorName, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const CRITIC: DirectorName<String> = DirectorName::new("critic");
const READ_VERDICT: FunctionName<String, Verdict> = FunctionName::new("read-verdict");

const JUDGE: &str = r#"Judge the tagline you are given.
Reply with JSON: {"publish": true or false, "reason": "..."}."#;

#[derive(Serialize, Deserialize, Shaped)]
struct Verdict {
    publish: bool,
    reason: String,
}

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Reviewed {
    reason: String,
    url: String,
}

fn read_verdict(reply: String) -> Result<Verdict, serde_json::Error> {
    serde_json::from_str(&reply)
}

/// Publishes a tagline, and answers its address.
#[tool]
fn publish(text: String) -> String {
    format!("https://example.com/{}", text.len())
}

fn review() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("review");
    let tagline: Later<String> = doc.input();

    let reply = doc.add("judge", run(CRITIC).input(&tagline));
    let verdict = doc.add("verdict", compute(READ_VERDICT).input(&reply));
    let post = call!(publish { text: tagline }).when(&verdict.publish);
    let url = doc.add("post", post).or("nowhere");

    doc.output(later!(Reviewed {
        reason: verdict.reason,
        url,
    }));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let review = Registry::new()
        .director(Agent::new(CRITIC).system_prompt(JUDGE))
        .function(READ_VERDICT, "1", read_verdict)
        .tool(publish::tool())
        .load(&review()?)?;
    let model = Scripted::new([
        r#"{"publish": true, "reason": "Short and clear."}"#,
        r#"{"publish": false, "reason": "Too long."}"#,
        "I like it.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let run = runtime.start(&review, "Boil water with sunshine.").await?;
    println!("{:?}", run.output::<Reviewed>().await?);
    // Reviewed { reason: "Short and clear.", url: "https://example.com/25" }

    let long = "Boil your water with nothing but the sun.";
    let run = runtime.start(&review, long).await?;
    println!("{:?}", run.output::<Reviewed>().await?);
    // Reviewed { reason: "Too long.", url: "nowhere" }

    let run = runtime.start(&review, "Sun-boiled water.").await?;
    println!("{}", run.output::<Reviewed>().await.unwrap_err());
    // the run failed: compute-function: step verdict: expected value at line 1 column 1
    Ok(())
}
