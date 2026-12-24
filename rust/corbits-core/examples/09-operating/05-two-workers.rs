//! Two workers share one set of stores, and each holds another agent. A worker
//! takes only the runs whose director it holds, so the greeting goes to the one
//! that has the greeter. Each brings a model of its own. An event's `actor`
//! names the worker that wrote it. `cargo run --example two-workers`
//!
//! It prints:
//!
//! ```text
//! worker-en: Hello!
//! worker-fr: Bonjour !
//! ```

use corbits_core::testing::Scripted;
use corbits_core::{Agent, BuildError, LocalRuntime, Runs, Stores};

fn worker(
    name: &str,
    stores: &Stores,
    agent: Agent,
    says: &str,
) -> Result<LocalRuntime, BuildError> {
    LocalRuntime::builder()
        .name(name)
        .stores(stores.clone())
        .director(agent)
        .inference(Scripted::new([says]))
        .build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let stores = Stores::in_memory();
    let greeter = Agent::new("greeter").system_prompt("Greet.");
    let _english = worker("worker-en", &stores, greeter, "Hello!")?;
    let translator = Agent::new("translator").system_prompt("Translate into French.");
    let _french = worker("worker-fr", &stores, translator, "Bonjour !")?;

    let runs = Runs::over(stores);
    for director in ["greeter", "translator"] {
        let run = runs.start(director, "Good morning.").await?;
        let reply = run.ended().await?.reply.unwrap_or_default();
        let events = run.events().await?;
        let last = events.last().ok_or("an empty log")?;
        println!("{}: {reply}", last.actor.executor_id);
    }
    Ok(())
}
