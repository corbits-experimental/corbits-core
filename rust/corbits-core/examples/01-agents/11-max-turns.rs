//! A model that never stops calling its tool. `max_turns` limits how many
//! turns the model takes to answer one message: the next message starts the
//! count again, so a conversation is bounded by the task and not over its
//! life. Past the limit the run fails, and says which agent and what limit,
//! instead of spending tokens for ever. `cargo run --example max-turns`

use corbits_core::testing::{call_tool, Scripted};
use corbits_core::{tool, Agent, LocalRuntime};

/// The build's status now.
#[tool]
fn build_status() -> &'static str {
    "running"
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let agent = Agent::new("poller")
        .system_prompt("Wait until the build is green, then say so.")
        .tool(build_status::tool())
        .max_turns(3);

    let model = Scripted::new([(); 3].map(|()| call_tool("build_status", ())));
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let ask = "Tell me when the build is green.";
    let report = runtime.run(&agent, ask).await?;

    println!("{:?}", report.status); // Failed
    let why = report.error.ok_or("it did not fail")?;
    println!("{:?}", why.code()); // Some("max-turns")
    println!("{}", why.message);
    // agent poller asked for a tool and reached max_turns (3) turns in one cycle; raise max_turns if the task needs more
    Ok(())
}
