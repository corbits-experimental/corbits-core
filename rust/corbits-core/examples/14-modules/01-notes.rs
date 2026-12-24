//! A module adds events of its own to the log, beside the built-in ones. An
//! `EventName` names one and says what it holds, and `ModuleOf` folds them to a
//! state. This is the smallest: one event, and a list of what it said.
//! `10-under-the-hood/02-module` has inputs and an op as well.
//! `cargo run --example notes`

use corbits_core::modules::{EventName, InvalidModule, ModuleOf, StateName};
use corbits_core::{DirectorError, DirectorFn, Draft, LocalRuntime, On, Shaped};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Shaped)]
struct Note {
    text: String,
}

const NOTES: StateName<Vec<String>> = StateName::new("notes");
const ADDED: EventName<Note> = EventName::new("notes", "added");

fn write(run: &mut Draft<'_>) -> Result<(), DirectorError> {
    if let On::Started = run.on() {
        let opened = "opened".to_string();
        run.record(ADDED, &Note { text: opened });
        let text = run.input()?;
        run.record(ADDED, &Note { text });
        run.complete(());
    }
    Ok(())
}

/// A run takes the events of a module only from a director that declares it.
fn journal() -> Result<DirectorFn, InvalidModule> {
    let notes = ModuleOf::new(NOTES, 1).event(ADDED, |notes, note| notes.push(note.text));
    Ok(DirectorFn::new("journal", "1", write).module(notes.build()?))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let run = runtime.start(&journal()?, "a first entry").await?;
    println!("{:?}", run.ended().await?.status); // Completed

    let state = run.state().await?;
    println!("{:?}", state.module_state(NOTES)?); // ["opened", "a first entry"]
    let events = run.events().await?;
    let kinds: Vec<_> = events.iter().map(|event| event.kind()).collect();
    println!("{}", kinds.join("\n"));
    // run.started
    // director.resolved
    // notes:added
    // notes:added
    // run.completed
    Ok(())
}
