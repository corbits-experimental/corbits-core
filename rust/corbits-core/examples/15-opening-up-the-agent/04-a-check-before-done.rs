//! A check before the agent is done. A loop around one question is an
//! `async fn`: ask the model, have a tool check that the reply names a source
//! that exists, and ask again with what was wrong, four times at most. The
//! reply waits for the verdict, and each of them is a step in the log.
//! `cargo run --example a-check-before-done`

use std::sync::Arc;

use corbits_core::testing::Scripted;
use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

/// Whether an answer cites a source of the library.
#[tool]
fn cites(text: String) -> bool {
    text.contains("source: NOAA")
}

const TRIES: u32 = 4;
const INSTRUCTIONS: &str = "Answer what you are asked, citing a source.";

async fn answer(flow: Flow, question: String) -> Result<String, Failure> {
    let mut ask = question.clone();
    for _ in 0..TRIES {
        let reply = flow.prompt(INSTRUCTIONS, &ask).await?;
        let text = reply.clone();
        if flow.call(cites { text }).await? {
            return Ok(reply);
        }
        ask = format!("{question}\nYou said: {reply}\nThat cites no source. Name one.");
    }
    Err(Failure::new("no-source", "no answer cited a source"))
}

fn researcher() -> Workflow {
    Workflow::new("researcher", "1", answer).tool(cites::tool())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Arc::new(Scripted::new([
        "Tides follow the moon.",
        "Tides follow the moon (source: NOAA).",
    ]));
    let runtime = LocalRuntime::builder().inference(model.clone()).build()?;
    let question = "What drives the tides?";
    let run = runtime.start(&researcher(), question).await?;
    println!("{}", run.output::<String>().await?); // Tides follow the moon (source: NOAA).
    println!("{}", model.asked()[1].turns[0].text());
    // What drives the tides?
    // You said: Tides follow the moon.
    // That cites no source. Name one.
    Ok(())
}

#[cfg(test)]
mod tests {
    use corbits_core::testing::TestRun;

    use super::*;

    #[test]
    fn it_gives_up_on_a_model_that_never_cites() {
        let mut run = TestRun::start(researcher(), "Why?");
        for _ in 0..TRIES {
            run.model_replies("Because.");
            run.tool_replies(cites::TOOL, false);
        }
        assert_eq!(
            run.output::<String>().unwrap_err().code(),
            Some("no-source")
        );
    }
}
