//! `04-a-conditional-step` as data. `when` makes a step conditional. One whose
//! condition is false is skipped, and the log says so. What it would have given
//! has no value then, so whoever reads it says by `or` what to read instead.
//! `cargo run --example a-conditional-step-document`

use corbits_core::document::{run, DocumentBuilder, InvalidDocument, Later, Registry};
use corbits_core::testing::Scripted;
use corbits_core::{Agent, DirectorName, LocalRuntime, Shaped, WorkflowDocument};
use serde::{Deserialize, Serialize};

const WRITER: DirectorName<String> = DirectorName::new("writer");
const TRANSLATOR: DirectorName<String> = DirectorName::new("translator");

#[derive(Serialize, Deserialize, Shaped)]
struct News {
    text: String,
    language: String,
}

fn notice() -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new("notice");
    let news: Later<News> = doc.input();

    let draft = doc.add("draft", run(WRITER).input(&news.text));
    let french = run(TRANSLATOR)
        .input(&draft)
        .when(news.language.equals("fr"));
    let french = doc.add("translate", french);

    doc.output(french.or(&draft));
    doc.build()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let write = "Write a one-line notice for the news you are given.";
    let translate = "Translate the text you are given into French.";
    let notice = Registry::new()
        .director(Agent::new(WRITER).system_prompt(write))
        .director(Agent::new(TRANSLATOR).system_prompt(translate))
        .load(&notice()?)?;
    let model = Scripted::new(["Closed Friday.", "Closed Friday.", "Fermé vendredi."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let news = |language: &str| News {
        text: "The shop closes on Friday.".into(),
        language: language.into(),
    };

    let english = runtime.start(&notice, news("en")).await?;
    println!("{}", english.output::<String>().await?); // Closed Friday.
    let state = english.state().await?;
    println!("{:?}", state.step_phase("translate")); // Some(Skipped)

    let french = runtime.start(&notice, news("fr")).await?;
    println!("{}", french.output::<String>().await?); // Fermé vendredi.
    let state = french.state().await?;
    println!("{:?}", state.step_phase("translate")); // Some(Completed)
    Ok(())
}
