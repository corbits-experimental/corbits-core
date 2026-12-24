//! `flow.child` runs an agent, or another workflow, as a step: a run of its
//! own, with its own log, whose answer is the step's. It is started by its
//! `DirectorName`, which says what it takes and gives, and the workflow
//! carries the agents it starts. For one question with no tools a
//! `flow.prompt` will do. `cargo run --example an-agent-as-a-step`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

const WRITER: DirectorName<String> = DirectorName::new("writer");
const TRANSLATOR: DirectorName<String> = DirectorName::new("translator");

#[derive(Debug, Serialize, Deserialize)]
struct Tagline {
    draft: String,
    french: String,
}

async fn tagline(flow: Flow, product: String) -> Result<Tagline, Failure> {
    let draft = flow.child(WRITER, &product).await?;
    let french = flow.child(TRANSLATOR, &draft).await?;
    Ok(Tagline { draft, french })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let write = "Write a one-line tagline for the product you are given.";
    let translate = "Translate the text you are given into French.";
    let tagline = Workflow::new("tagline", "1", tagline)
        .child(Agent::new(WRITER).system_prompt(write))
        .child(Agent::new(TRANSLATOR).system_prompt(translate));

    // One scripted model answers both agents, in the order the steps run.
    let model = Scripted::new(["Boil water with sunshine.", "L'eau bout au soleil."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&tagline, "a solar kettle").await?;
    println!("{:?}", run.output::<Tagline>().await?);
    // Tagline { draft: "Boil water with sunshine.", french: "L'eau bout au soleil." }

    println!("{} runs of their own", run.state().await?.children.len()); // 2 runs of their own
    Ok(())
}
