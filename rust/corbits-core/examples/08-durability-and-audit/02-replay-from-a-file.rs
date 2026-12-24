//! A log is read back with nothing of the program that wrote it. An `Event` is
//! JSON, so a file with one on each line is a log, whichever language wrote it.
//! The first half saves a run so. The second reads the file: no runtime, no
//! agent, no model. `cargo run --example replay-from-a-file`
//!
//! It prints:
//!
//! ```text
//! Completed
//! User: Hi, I'm Ada.
//! Assistant: Hello, Ada!
//! ```

use std::fs;
use std::path::Path;

use corbits_core::event::Event;
use corbits_core::state::fold;
use corbits_core::testing::Scripted;
use corbits_core::{Agent, LocalRuntime};

type Error = Box<dyn std::error::Error>;

async fn save_a_run(file: &Path) -> Result<(), Error> {
    let agent = Agent::new("greeter").system_prompt("Greet the user.");
    let model = Scripted::new(["Hello, Ada!"]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let run = runtime.start(&agent, "Hi, I'm Ada.").await?;
    run.ended().await?;

    let mut lines = String::new();
    for event in run.events().await? {
        lines += &serde_json::to_string(&event)?;
        lines += "\n";
    }
    fs::write(file, lines)?;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    let file = std::env::temp_dir().join(format!("replay-{}.jsonl", std::process::id()));
    save_a_run(&file).await?;

    let lines = fs::read_to_string(&file)?;
    fs::remove_file(&file)?;
    // Each line is checked as it is read: what is no event is an error.
    let events = lines.lines().map(serde_json::from_str);
    let events: Vec<Event> = events.collect::<Result<_, _>>()?;
    let state = fold(&events, None);

    println!("{:?}", state.status.status);
    for entry in state.conversation.iter() {
        println!("{:?}: {}", entry.turn.role, entry.turn.text());
    }
    Ok(())
}
