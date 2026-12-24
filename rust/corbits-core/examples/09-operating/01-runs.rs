//! The process that does the work and the one that serves people share nothing
//! but the stores. The first holds the agent and its tools. The second holds
//! `Runs` over the same stores, and the director's name: it starts a run,
//! waits until that asks something, answers for the person who is signed in,
//! and reads what came of it. `cargo run --example runs`

use corbits_core::readers::answers;
use corbits_core::testing::{call_tool, say, Scripted};
use corbits_core::{tool, Agent, BuildError, GateAnswer, LocalRuntime, Principal, Runs, Stores};

/// Deploys the site.
#[tool(needs_approval)]
fn deploy() -> String {
    "Deployed v42.".into()
}

/// The process that does the work. It works until it is dropped.
fn worker(stores: Stores) -> Result<LocalRuntime, BuildError> {
    let agent = Agent::new("deployer")
        .system_prompt("Deploy when asked.")
        .tool(deploy::tool());
    let model = Scripted::new([call_tool("deploy", ()), say("Deployed v42.")]);
    LocalRuntime::builder()
        .stores(stores)
        .director(agent)
        .inference(model)
        .build()
}

/// The process that serves people.
async fn ship(runs: &Runs) -> Result<(), Box<dyn std::error::Error>> {
    let run = runs.start("deployer", "Ship it.").await?;
    let gate = run.gate("deploy").await?;
    let call = gate.call.as_ref().ok_or("it asks about no call")?;
    println!("may it call {}?", call.name); // may it call deploy?

    let yes = GateAnswer::approved().by(Principal::new("pat")?);
    run.answer(&gate, yes).await?;
    let report = run.ended().await?;
    println!("{}", report.reply.unwrap_or_default()); // Deployed v42.

    let answers = answers(&run.events().await?);
    println!("{:?}", answers[0].answer.principal); // Some("pat")
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let _worker = worker(stores.clone())?;
    ship(&Runs::over(stores)).await
}
