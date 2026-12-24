//! An agent shortens a tagline, again and again, until it is short enough: a
//! `for` over `flow.child`. Each time round is a run of its own, told what was
//! wrong with the last. `cargo run --example a-loop`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, Failure, Flow, LocalRuntime, Workflow};

const EDITOR: DirectorName<String> = DirectorName::new("editor");
const ATTEMPTS: u32 = 5;

async fn shorten(flow: Flow, tagline: String) -> Result<String, Failure> {
    let mut ask = tagline;
    for attempt in 1..=ATTEMPTS {
        let shorter = flow.child(EDITOR, &ask).await?;
        if shorter.split(' ').count() <= 3 {
            return Ok(shorter);
        }
        ask = format!("Attempt {attempt} was too long: {shorter}");
    }
    Err(Failure::new("too-long", ask))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let editor =
        Agent::new(EDITOR).system_prompt("Shorten the tagline you are given. Reply with it alone.");
    let shorten = Workflow::new("shorten", "1", shorten).child(editor);

    let model = Scripted::new([
        "Boil water with sunshine.",
        "Water boiled by sunshine.",
        "Sun-boiled water.",
    ]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let tagline = "Boil your water with nothing but sunshine.";
    let run = runtime.start(&shorten, tagline).await?;
    println!("{}", run.output::<String>().await?); // Sun-boiled water.
    println!("{} runs", run.state().await?.children.len()); // 3 runs
    Ok(())
}
