//! A step that is done only sometimes is an `if` around its await. The log
//! holds the steps that were awaited, and says nothing of one that was not.
//! `cargo run --example a-conditional-step`

use corbits_core::testing::Scripted;
use corbits_core::{Failure, Flow, LocalRuntime, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct News {
    text: String,
    language: String,
}

async fn notice(flow: Flow, news: News) -> Result<String, Failure> {
    let write = "Write a one-line notice for the news you are given.";
    let mut notice = flow.prompt(write, news.text).named("draft").await?;
    if news.language == "fr" {
        let translate = "Translate the text you are given into French.";
        notice = flow.prompt(translate, notice).named("translate").await?;
    }
    Ok(notice)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Scripted::new(["Closed Friday.", "Closed Friday.", "Fermé vendredi."]);
    let runtime = LocalRuntime::builder().inference(model).build()?;
    let notice = Workflow::new("notice", "1", notice);
    let news = |language: &str| News {
        text: "The shop closes on Friday.".into(),
        language: language.into(),
    };

    let english = runtime.start(&notice, news("en")).await?;
    println!("{}", english.output::<String>().await?); // Closed Friday.
    let steps = english.state().await?.steps;
    println!("{:?}", steps.keys().collect::<Vec<_>>()); // ["draft"]

    let french = runtime.start(&notice, news("fr")).await?;
    println!("{}", french.output::<String>().await?); // Fermé vendredi.
    let steps = french.state().await?.steps;
    println!("{:?}", steps.keys().collect::<Vec<_>>()); // ["draft", "translate"]
    Ok(())
}
