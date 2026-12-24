//! Three reviewers read one draft at once, and an editor weighs what they
//! say: a workflow document beside the code, checked by the compiler.
//! `cargo run --example document-fan-out`

use corbits_core::document::{include_workflow_document, Registry};
use corbits_core::testing::{say, ScriptedBy};
use corbits_core::{Agent, LocalRuntime};
use serde_json::Value;

const REVIEW: &str = "Review the draft you are given in one sentence.";
const WEIGH: &str = "Weigh the reviews you are given; say publish or not.";

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let review = include_workflow_document!("../documents/fan_out.json");

    let review = Registry::new()
        .director(Agent::new("reviewer").system_prompt(REVIEW))
        .director(Agent::new("editor").system_prompt(WEIGH))
        .load(&review)?;

    let model = ScriptedBy::new(|system, _| match system {
        WEIGH => say("Not yet: fix the facts."),
        _ => say("It takes two minutes."),
    });
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime
        .start(&review, "Our kettle boils water in one minute.")
        .await?;
    let output: Value = run.output().await?;
    println!("{output:#}");
    // {
    //   "facts": "It takes two minutes.",
    //   "legal": "It takes two minutes.",
    //   "style": "It takes two minutes.",
    //   "verdict": "Not yet: fix the facts."
    // }
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::document::{later, run, DocumentBuilder};
    use corbits_core::{DirectorName, Shaped};
    use serde::Serialize;

    use super::*;

    #[derive(Serialize, Shaped)]
    struct Reviews {
        style: String,
        facts: String,
        legal: String,
    }

    /// The same document, made by Rust.
    #[test]
    fn a_builder_makes_the_file() {
        const REVIEWER: DirectorName<String> = DirectorName::new("reviewer");
        const EDITOR: DirectorName<Reviews> = DirectorName::new("editor");

        let mut doc = DocumentBuilder::new("review");
        let style = doc.add("style", run(REVIEWER));
        let facts = doc.add("facts", run(REVIEWER));
        let legal = doc.add("legal", run(REVIEWER));
        let reviews = later!(Reviews {
            style,
            facts,
            legal,
        });
        doc.add("verdict", run(EDITOR).input(reviews));

        let file = include_workflow_document!("../documents/fan_out.json");
        assert_eq!(doc.build().unwrap().as_json(), file.as_json());
    }
}
