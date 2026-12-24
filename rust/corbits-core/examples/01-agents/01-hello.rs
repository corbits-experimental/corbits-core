//! `Agent::new` describes an agent: an id and a system prompt. A
//! `LocalRuntime` runs it in this process. One such execution is a run, and
//! `run` waits for its end and gives a report of it. The model here is
//! scripted: `Scripted` lists its replies in order, so the example runs offline
//! and prints the same every time. A real model is an adapter of its provider,
//! given to `inference` in its place. `cargo run --example hello`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("greeter").system_prompt("Greet the user in one short sentence.");

    let model = Scripted::new(["Hello, Ada!"]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let report = runtime.run(&agent, "Hi, I'm Ada.").await?;

    println!("{:?}", report.status); // Completed
    println!("{}", report.reply.unwrap_or_default()); // Hello, Ada!
    Ok(())
}
