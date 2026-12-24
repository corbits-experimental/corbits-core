//! Two models in one runtime. An agent's `source` names the model that
//! answers it, and a runtime has one `Inference`: so one that holds several
//! models sends each request to the one named. Here both are scripted. In a
//! program, "fast" could be a small model and "smart" a large one.
//! `cargo run --example two-models`

use std::collections::HashMap;

use corbits_core::ports::driven::{Inference, InferenceInput, InferenceOutput, PortContext};
use corbits_core::testing::Scripted;
use corbits_core::{async_trait, Agent, Failure, LocalRuntime};

struct BySource(HashMap<&'static str, Box<dyn Inference>>);

#[async_trait]
impl Inference for BySource {
    async fn complete(
        &self,
        input: InferenceInput,
        context: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let id = &input.source.source_id;
        let unknown = || Failure::new("unknown-source", format!("no model is called {id}"));
        let model = self.0.get(&**id).ok_or_else(unknown)?;
        model.complete(input, context).await
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let triager = Agent::new("triager")
        .system_prompt("Label the ticket: bug, question or idea. One word.")
        .source("fast");
    let writer = Agent::new("writer")
        .system_prompt("Draft a friendly reply to the ticket.")
        .source("smart");

    let fast = Scripted::new(["bug"]);
    let smart = Scripted::new(["Sorry! A fix is coming."]);
    let models = BySource(HashMap::from([
        ("fast", Box::new(fast) as Box<dyn Inference>),
        ("smart", Box::new(smart)),
    ]));
    let runtime = LocalRuntime::builder().inference(models).build()?;

    let ticket = "The export button does nothing.";
    let triage = runtime.run(&triager, ticket).await?;
    let draft = runtime.run(&writer, ticket).await?;
    println!("{}", triage.reply.unwrap_or_default()); // bug
    println!("{}", draft.reply.unwrap_or_default()); // Sorry! A fix is coming.
    Ok(())
}
