//! A worker: claims the runs of an agent from a hub, over HTTP, and executes
//! them until ctrl-c or until the hub refuses it. The model is a parrot, so
//! it needs no provider: give `inference` an adapter of one for a real agent.
//!
//! ```text
//! HUB_TOKEN=<executor token> cargo run --example worker <hub-url>
//! ```

use std::convert::Infallible;

use corbits_core::ports::driven::{Inference, InferenceInput, InferenceOutput, PortContext, Turn};
use corbits_core::ports::http::HttpPorts;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{async_trait, json, Agent, Failure, Shaped, Tool, Worker};
use serde::Deserialize;

#[derive(Deserialize, Shaped)]
struct Said {
    text: String,
}

async fn echo(said: Said) -> Result<String, Infallible> {
    Ok(said.text)
}

/// A model that asks `echo` to say what it was told, then says it is done.
struct Parrot;

#[async_trait]
impl Inference for Parrot {
    async fn complete(
        &self,
        input: InferenceInput,
        context: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        // The last turn has no words once it is what `echo` answered.
        let said = input.turns.last().map(Turn::text).unwrap_or_default();
        let reply = if said.is_empty() {
            say("I said it back.")
        } else {
            call_tool("echo", json!({ "text": said }))
        };
        Scripted::new([reply]).complete(input, context).await
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::args().nth(1).ok_or("give the hub's url")?;
    let token = std::env::var("HUB_TOKEN").map_err(|_| "set HUB_TOKEN to an executor's token")?;

    let agent = Agent::new("demo/agent").tool(Tool::new("echo", "Says the text back.", echo));
    let worker = Worker::builder(HttpPorts::builder(url, token).build()?)
        .director(agent)
        .inference(Parrot)
        .build()?;
    worker.run_until(tokio::signal::ctrl_c()).await?;
    Ok(())
}
