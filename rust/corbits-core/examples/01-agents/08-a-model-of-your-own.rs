//! `Inference` is what a runtime asks for a model's replies, and a type that
//! implements it, with one `async` method, is an adapter of a provider. It
//! turns the request into what the provider takes, and the provider's answer
//! into a turn, what it cost and why it stopped. One for agents with tools
//! sends `input.tools` too, and reads the calls out of the answer. The
//! provider here is a function in this file, `post`, that stands for its HTTP
//! API, so the example runs offline. `cargo run --example a-model-of-your-own`

use corbits_core::ports::driven::{
    Inference, InferenceInput, InferenceOutput, PortContext, Role, StopReason, TokenUsage, Turn,
};
use corbits_core::readers::total_usage;
use corbits_core::time::iso;
use corbits_core::{async_trait, json, Agent, Failure, LocalRuntime};
use serde::Deserialize;
use serde_json::Value;

/// What the provider answers a request with.
#[derive(Deserialize)]
struct Completion {
    text: String,
    tokens_in: u32,
    tokens_out: u32,
}

/// In place of `client.post(url).json(&body).send().await`.
fn post(body: &Value) -> Result<Value, std::io::Error> {
    let said = body["messages"][1]["content"].as_str();
    let said = said.ok_or(std::io::Error::other("the request says nothing"))?;
    Ok(json!({
        "text": format!("You said: {said}"),
        "tokens_in": 12,
        "tokens_out": 4,
    }))
}

struct Parrot;

#[async_trait]
impl Inference for Parrot {
    async fn complete(
        &self,
        input: InferenceInput,
        _: PortContext,
    ) -> Result<InferenceOutput, Failure> {
        let system = input.options.and_then(|options| options.system_prompt);
        let mut messages = vec![json!({ "role": "system", "content": system })];
        messages.extend(input.turns.iter().map(|turn| {
            let role = match turn.role {
                Role::Assistant => "assistant",
                _ => "user",
            };
            json!({ "role": role, "content": turn.text() })
        }));

        // A failure that may pass says so, and the agent asks again.
        let answer = post(&json!({ "messages": messages }));
        let answer =
            answer.map_err(|why| Failure::caused_by("unreachable", &why).with_retryable(true))?;
        let answer: Completion = serde_json::from_value(answer)
            .map_err(|why| Failure::caused_by("unexpected-answer", &why))?;

        let turn = Turn::assistant(answer.text, iso(std::time::SystemTime::now()));
        let usage = TokenUsage {
            input: answer.tokens_in.into(),
            output: answer.tokens_out.into(),
            cache_read: 0.into(),
            cache_write: 0.into(),
            thinking: 0.into(),
        };
        Ok(InferenceOutput::new(turn, usage, StopReason::End))
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("greeter").system_prompt("Greet the user in one short sentence.");
    let runtime = LocalRuntime::builder().inference(Parrot).build()?;
    let run = runtime.start(&agent, "Hi, I'm Ada.").await?;
    let report = run.ended().await?;

    println!("{}", report.reply.unwrap_or_default()); // You said: Hi, I'm Ada.
    let spent = total_usage(&run.state().await?);
    let (input, output) = (spent.input.get(), spent.output.get());
    println!("{input} tokens in, {output} out"); // 12 tokens in, 4 out
    Ok(())
}
