//! A model that fails twice and then answers. A failure marked retryable does
//! not fail the run: the agent sets a timer, waits, and asks again. `retry`
//! says how many times it asks in all, and the first wait, which doubles after
//! each failure. A `Failure` among the replies of a scripted model has it fail
//! so. `cargo run --example retries`

use std::time::Duration;

use corbits_core::testing::{say, Scripted};
use corbits_core::{Agent, Failure, LocalRuntime};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("answerer")
        .system_prompt("Answer in one word.")
        // Short waits keep the example quick. Unsaid, it is 3 times, 1 s apart.
        .retry(3, Duration::from_millis(10));

    let busy = || Failure::new("rate-limited", "overloaded").with_retryable(true);
    let model = Scripted::new([busy().into(), busy().into(), say("Lisbon.")]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "Capital of Portugal?").await?;
    let report = run.ended().await?;

    println!("{}", report.reply.unwrap_or_default()); // Lisbon.
    println!("waited {} times", run.state().await?.timers.len()); // waited 2 times
    Ok(())
}
