//! A port is a trait, so to change what goes through one, write another that
//! calls it. This one stands before any model and blanks out a word before the
//! provider sees it. Only what is sent is changed: the log still holds what the
//! user wrote. `cargo run --example decorate-a-port`

use std::sync::Arc;

use corbits_core::ports::driven::{
    ContentBlock, Inference, InferenceInput, InferenceOutput, PortContext,
};
use corbits_core::testing::Scripted;
use corbits_core::{async_trait, Agent, Failure, LocalRuntime};

struct Redacting<I>(I);

#[async_trait]
impl<I: Inference> Inference for Redacting<I> {
    async fn complete(
        &self,
        mut input: InferenceInput,
        context: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        for block in input.turns.iter_mut().flat_map(|turn| &mut turn.content) {
            if let ContentBlock::Text { text, .. } = block {
                *text = text.replace("hunter2", "[redacted]");
            }
        }
        self.0.complete(input, context).await
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("vault").system_prompt("Store what you're told.");
    let provider = Arc::new(Scripted::new(["Stored."]));
    let runtime = LocalRuntime::builder()
        .inference(Redacting(provider.clone()))
        .build()?;

    let run = runtime.start(&agent, "My password is hunter2.").await?;
    run.ended().await?;

    let sent = &provider.asked()[0].turns[0];
    println!("{}", sent.text()); // My password is [redacted].
    let logged = &run.state().await?.conversation[0].turn;
    println!("{}", logged.text()); // My password is hunter2.
    Ok(())
}
