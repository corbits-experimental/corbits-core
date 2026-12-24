//! `flow.prompt` asks a model, and `read` makes a type of its reply. The
//! model is told the shape of the type, and is asked again when its reply does
//! not fit: three times unless `retry` says how often. What fits is a value
//! like any other, so an `if` reads its field.
//! `cargo run --example a-prompt`

use corbits_core::testing::Scripted;
use corbits_core::{tool, Failure, Flow, LocalRuntime, Shaped, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Verdict {
    /// Whether the tagline is good enough to publish.
    publish: bool,
    reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct Reviewed {
    reason: String,
    url: Option<String>,
}

/// Publishes a tagline, and answers its address.
#[tool]
fn publish(text: String) -> String {
    format!("https://example.com/{}", text.len())
}

async fn review(flow: Flow, tagline: String) -> Result<Reviewed, Failure> {
    let verdict = flow
        .prompt("Judge the tagline you are given.", &tagline)
        .read::<Verdict>()
        .await?;
    let reason = verdict.reason;
    if !verdict.publish {
        return Ok(Reviewed { reason, url: None });
    }
    let url = Some(flow.call(publish { text: tagline }).await?);
    Ok(Reviewed { reason, url })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let review = Workflow::new("review", "1", review).tool(publish::tool());
    let model = Scripted::new([
        r#"{"publish": true, "reason": "Short and clear."}"#,
        // The second run's model first forgets the shape.
        "I do not like it.",
        r#"{"publish": false, "reason": "Too long."}"#,
        // The third run's never finds it.
        "I like it.",
        "I like it!",
        "I said I like it.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let run = runtime.start(&review, "Boil water with sunshine.").await?;
    println!("{:?}", run.output::<Reviewed>().await?);
    // Reviewed { reason: "Short and clear.", url: Some("https://example.com/25") }

    let long = "Boil your water with nothing but the sun.";
    let run = runtime.start(&review, long).await?;
    println!("{:?}", run.output::<Reviewed>().await?);
    // Reviewed { reason: "Too long.", url: None }

    let run = runtime.start(&review, "Sun-boiled water.").await?;
    println!("{}", run.output::<Reviewed>().await.unwrap_err());
    // the run failed: unexpected-output: the output of step prompt-3: invalid type: string "I said I like it.", expected struct Verdict

    // What a run is started with is read as the function's argument.
    let run = runtime.start(&review, 42).await?;
    println!("{}", run.output::<Reviewed>().await.unwrap_err());
    // the run failed: invalid-input: the run's input: invalid type: integer `42`, expected a string
    Ok(())
}
