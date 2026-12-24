//! The first part of a log is itself a run that did exactly that much. `fork`
//! makes a new run of the first events of another, which then goes its own way.
//! The cut falls where events that were written together end, such as just
//! before an input. Here that is the second message: the copy hears another,
//! and the original stays as it was. `cargo run --example rewind-a-conversation`

use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("cook")
        .system_prompt("Help the user decide what to cook. Be brief.")
        .conversation();
    let model = Scripted::new(["Pasta or rice?", "Tomato or pesto?", "Fried or risotto?"]);
    let runtime = LocalRuntime::builder().inference(model).build()?;

    let run = runtime.start(&agent, "Hello!").await?;
    run.settled().await?;
    run.send("Pasta.").await?;
    let original = run.settled().await?;

    // The first message started the run, so the second is the first input.
    let events = run.events().await?;
    let mut inputs = events
        .iter()
        .filter(|event| event.kind() == "input.message");
    let second = inputs.next().ok_or("no second message")?;
    let through = second.seq - 1;
    let fork = run.fork(through).await?;
    fork.send("Rice.").await?;
    let forked = fork.settled().await?;

    println!("{through}"); // 7
    println!("{}", original.reply.unwrap_or_default()); // Tomato or pesto?
    println!("{}", forked.reply.unwrap_or_default()); // Fried or risotto?
    Ok(())
}
