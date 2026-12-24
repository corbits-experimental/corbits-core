//! Steps that need nothing of each other are awaited together, by
//! `tokio::try_join!`: three reviewers read one draft at once, and an editor
//! weighs what all of them said. As a document this is
//! `07-workflow-documents/02-document-fan-out`; a list of steps, as long as it
//! comes, is `07-fan-out`. `cargo run --example steps-at-once`

use corbits_core::testing::{say, ScriptedBy};
use corbits_core::{Failure, Flow, LocalRuntime, Workflow};

const STYLE: &str = "Review the style of the draft in one sentence.";
const FACTS: &str = "Review the facts of the draft in one sentence.";
const LEGAL: &str = "Say in one sentence whether the draft is lawful.";
const WEIGH: &str = "Weigh the reviews you are given; say publish or not.";

async fn review(flow: Flow, draft: String) -> Result<String, Failure> {
    // The first to fail is the answer, and the others are let go.
    let (style, facts, legal) = tokio::try_join!(
        flow.prompt(STYLE, &draft),
        flow.prompt(FACTS, &draft),
        flow.prompt(LEGAL, &draft),
    )?;
    flow.prompt(WEIGH, format!("{style} {facts} {legal}")).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Who asks first is not said, so this model answers by what it is asked.
    let model = ScriptedBy::new(|system, said| match system {
        STYLE => say("Too plain."),
        FACTS => say("It takes two minutes."),
        LEGAL => say("Fine."),
        _ => say(format!("Not yet, I read: {said}")),
    });
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let review = Workflow::new("review", "1", review);

    let draft = "Our kettle boils water in one minute.";
    let run = runtime.start(&review, draft).await?;
    println!("{}", run.output::<String>().await?);
    // Not yet, I read: Too plain. It takes two minutes. Fine.
    Ok(())
}
