//! With `.conversation()` an agent does not complete once it has answered: it
//! waits for the next message. `start` begins the run, `send` adds what the
//! user says next, and `settled` waits until the agent has answered it and
//! rests again. `cargo run --example a-conversation`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("cook")
        .system_prompt("Help the user decide what to cook. Be brief.")
        .conversation();

    let model = Scripted::new(["Hi! Pasta or rice?", "Tomato or pesto?", "Pesto it is."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let chat = runtime.start(&agent, "Hello!").await?;
    chat.settled().await?;
    chat.send("Pasta.").await?;
    chat.settled().await?;
    chat.send("Pesto.").await?;
    let report = chat.settled().await?;

    println!("{:?} {:?}", report.status, report.waiting_on); // Running Some(Message)
    println!("{}", report.reply.unwrap_or_default()); // Pesto it is.
    Ok(())
}
