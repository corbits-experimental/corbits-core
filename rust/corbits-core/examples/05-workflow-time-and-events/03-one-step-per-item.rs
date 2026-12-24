//! A list that is known only once the run starts: `at_most` does a step for
//! each item, two at a time here, and gives what each gave in the list's
//! order. How many may fail is an `if`. `cargo run --example one-step-per-item`

use corbits_core::workflow::at_most;
use corbits_core::{tool, Failure, Flow, LocalRuntime, Workflow};

/// Sends the notice by one channel.
#[tool]
fn send(channel: String) -> Result<String, String> {
    if channel == "fax" {
        return Err("no fax line".into());
    }
    Ok(format!("sent by {channel}"))
}

async fn notify(flow: Flow, channels: Vec<String>) -> Result<Vec<Option<String>>, Failure> {
    let notices = channels.into_iter().map(|channel| {
        let step = format!("notify-{channel}");
        flow.call(send { channel }).named(step)
    });
    let sent = at_most(2, notices).await;
    if sent.iter().filter(|sent| sent.is_err()).count() > 1 {
        return Err(Failure::new("not-told", "more than one channel failed"));
    }
    Ok(sent.into_iter().map(Result::ok).collect())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let notify = Workflow::new("notify", "1", notify).tool(send::tool());
    let runtime = LocalRuntime::builder().build()?;

    let run = runtime.start(&notify, ["email", "fax", "sms"]).await?;
    let told: Vec<Option<String>> = run.output().await?;
    println!("{told:?}"); // [Some("sent by email"), None, Some("sent by sms")]

    let steps = run.state().await?.steps;
    let steps = steps
        .iter()
        .map(|(id, step)| format!("{id} {}", step.phase.as_str()));
    println!("{:?}", steps.collect::<Vec<_>>());
    // ["notify-email completed", "notify-fax failed", "notify-sms completed"]
    Ok(())
}
