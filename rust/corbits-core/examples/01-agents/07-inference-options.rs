//! `source` and `model` name the model that answers the agent. `max_tokens` and
//! `temperature` say how it is asked, and `options` the rest, such as whether it
//! thinks first. All go to the model with every request, beside the system
//! prompt. Each request is one event of the run's log,
//! `intent.inference.complete`, that holds what was sent. `cargo run --example inference-options`

use corbits_core::event::shapes::Thinking;
use corbits_core::event::{Call, Issued, Payload};
use corbits_core::testing::Scripted;
use corbits_core::{json, Agent, LocalRuntime};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("summarizer")
        .system_prompt("Summarize the text in one line.")
        .source("default")
        .model("small")
        .max_tokens(200)
        .temperature(0.2)
        .options(|options| options.thinking = Some(Thinking::new(false)));

    let model = Scripted::new(["Rain all week."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let week = "Mon rain. Tue rain. Wed rain. Thu rain. Fri rain.";
    let run = runtime.start(&agent, week).await?;
    run.ended().await?;

    for event in run.events().await? {
        if let Payload::Intent(intent) = &event.payload {
            if let Call::Kernel(Issued::InferenceComplete(asked)) = &intent.call {
                println!("{}", json!(asked.source)); // {"sourceId":"default","model":"small"}
                println!("{}", json!(asked.options));
                // {"maxTokens":200,"temperature":0.2,"thinking":{"enabled":false},"systemPrompt":"Summarize the text in one line."}
            }
        }
    }
    Ok(())
}
