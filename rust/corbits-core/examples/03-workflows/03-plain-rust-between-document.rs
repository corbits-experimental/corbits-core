//! `03-plain-rust-between` as data. A document computes nothing, so what the
//! function does between two steps is a step here: a `compute` names a
//! function of the registry, and the log keeps what it answered. The function
//! must be pure all the same. `cargo run --example plain-rust-between-document`

use corbits_core::document::{
    compute, later, run, DocumentBuilder, FunctionName, InvalidDocument, Registry,
};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const WRITER: DirectorName<String> = DirectorName::new("writer");
const MEASURE: FunctionName<String, Measured> = FunctionName::new("measure");
const CRITIC: DirectorName<Measured> = DirectorName::new("critic");

#[derive(Serialize, Deserialize, Shaped)]
struct Measured {
    tagline: String,
    words: usize,
}

#[derive(Debug, Serialize, Deserialize, Shaped)]
struct Judged {
    tagline: String,
    verdict: String,
}

fn measure(tagline: String) -> Measured {
    let words = tagline.split_whitespace().count();
    Measured { tagline, words }
}

fn tagline() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("tagline");
    let draft = doc.add("draft", run(WRITER));
    let measured = doc.add("measure", compute(MEASURE).input(&draft));
    let verdict = doc.add("review", run(CRITIC).input(&measured));
    doc.output(later!(Judged {
        tagline: draft,
        verdict,
    }));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let write = "Write a one-line tagline for the product you are given.";
    let judge = "Say whether the tagline you are given is short enough.";
    let tagline = Registry::new()
        .director(Agent::new(WRITER).system_prompt(write))
        .director(Agent::new(CRITIC).system_prompt(judge))
        // Raise the version when the function answers something else.
        .function(MEASURE, "1", measure)
        .load(&tagline()?)?;

    let model = Scripted::new(["Boil water with sunshine.", "Short enough."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&tagline, "a solar kettle").await?;
    println!("{:?}", run.output::<Judged>().await?);
    // Judged { tagline: "Boil water with sunshine.", verdict: "Short enough." }

    let steps = run.state().await?.steps;
    println!("{:?}", steps.keys().collect::<Vec<_>>());
    // ["draft", "measure", "review"]
    Ok(())
}
