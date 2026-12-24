//! A service whose users store workflows of their own: it says what is wrong
//! with one, what is missing, draws it, runs it, and lets a run finish under
//! the revision it began with. `cargo run --example document-service`
//!
//! It prints:
//!
//! ```text
//! {"refused":{"problems":[{"code":"names","at":"/steps/ask/after/0","line":5,"column":49,"message":"step ask: after names fnd, which is not a step; did you mean find?"},{"code":"path","at":"/output/from","line":8,"column":23,"message":"its output: path steps.great.output names great, which is not a step; did you mean greet?"}]}}
//! {"waits":{"revision":1,"missing":[{"kind":"function","name":"whisper","steps":["greet"]}]}}
//! {"ready":{"revision":2,"notes":[]}}
//! flowchart LR
//!   n0["find: tool find_customer"]
//!   n1["ask: tool ask_colleague"]
//!   n0 --> n1
//!   n2["greet: compute shout"]
//!   n1 --> n2
//!
//! {"ready":{"revision":3,"notes":[]}}
//! step greet changed: compute, input, tool
//! HELLO, ADA
//! new runs begin with sha256-3de514dbd4cc55fb0d6ac7760110700b4668dedee2cce2a7229f5d708593a291
//! ```

use std::collections::BTreeMap;

use corbits_core::document::{InvalidDocument, Need, Problem, Registry};
use corbits_core::{
    json, tool, BuildError, Director, GateAnswer, LocalRuntime, Run, RuntimeError, Stores,
    ToolAnswer, WorkflowDocument,
};
use serde::Serialize;
use serde_json::Value;

/// Looks a customer up.
#[tool]
fn find_customer(email: String) -> String {
    format!("customer {email}")
}

/// Asks a colleague, who answers when they have the time.
#[tool]
fn ask_colleague(input: String) -> ToolAnswer {
    ToolAnswer::ask(json!({ "about": input }))
}

/// What the users' workflows may name.
fn registry() -> Registry {
    Registry::new()
        .tools([find_customer::tool(), ask_colleague::tool()])
        .function("shout", "1", |text: String| text.to_uppercase())
}

/// What `PUT /workflows` answers.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Saved {
    /// 200: it runs now. What may not be meant is shown beside it.
    Ready {
        revision: usize,
        notes: Vec<Problem>,
    },
    /// 200: it is stored, and runs once these are there.
    Waits { revision: usize, missing: Vec<Need> },
    /// 422: it is no workflow. An editor underlines each line.
    Refused { problems: Vec<Problem> },
}

/// The table of workflows. A revision is never overwritten: a run under way
/// may need it.
#[derive(Default)]
struct Table(BTreeMap<String, Vec<WorkflowDocument>>);

impl Table {
    fn save(&mut self, text: &str) -> Saved {
        let document: WorkflowDocument = match text.parse() {
            Ok(document) => document,
            Err(why) => {
                let problems = why.problems().to_vec();
                return Saved::Refused { problems };
            }
        };
        let missing = registry().missing(&document);
        let notes = registry().notes(&document);
        let revisions = self.0.entry(document.id().to_owned()).or_default();
        // The same workflow in another layout is no new revision.
        if revisions.last() != Some(&document) {
            revisions.push(document);
        }
        let revision = revisions.len();
        if missing.is_empty() {
            Saved::Ready { revision, notes }
        } else {
            Saved::Waits { revision, missing }
        }
    }

    /// A runtime that holds the last revision of each workflow for new runs,
    /// and every earlier one for the runs that began with it.
    fn runtime(&self, stores: Stores) -> Result<LocalRuntime, BuildError> {
        let mut runtime = LocalRuntime::builder().stores(stores);
        for revisions in self.0.values() {
            let loaded = revisions.iter().rev().map(|one| registry().load(one));
            // One that waits for what is missing is not served yet.
            for (age, revision) in loaded.filter_map(Result::ok).enumerate() {
                runtime = match age {
                    0 => runtime.director(revision),
                    _ => runtime.previous(revision),
                };
            }
        }
        runtime.build()
    }

    async fn start(&self, on: &LocalRuntime, id: &str, input: Value) -> Result<Run, Refusal> {
        let last = self.0.get(id).and_then(|revisions| revisions.last());
        let loaded = registry().load(last.ok_or(Refusal::Unknown)?)?;
        Ok(on.start(&loaded, input).await?)
    }
}

#[derive(Debug, thiserror::Error)]
enum Refusal {
    #[error("no such workflow")]
    Unknown,
    #[error(transparent)]
    Invalid(#[from] InvalidDocument),
    #[error(transparent)]
    Runtime(#[from] RuntimeError),
}

const FIRST: &str = r#"{
  "id": "welcome",
  "steps": {
    "find": { "tool": "find_customer" },
    "ask": { "tool": "ask_colleague", "after": ["find"] },
    "greet": { "compute": "shout", "after": ["ask"] }
  },
  "output": { "from": "steps.greet.output" }
}"#;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut table = Table::default();

    // A user's mistakes, all of them, each at its place.
    let slips = FIRST
        .replace(r#"["find"]"#, r#"["fnd"]"#)
        .replace("steps.greet", "steps.great");
    println!("{}", json!(table.save(&slips)));

    // Right, and it names what is not here.
    let early = FIRST.replace("shout", "whisper");
    println!("{}", json!(table.save(&early)));

    println!("{}", json!(table.save(FIRST)));
    println!("{}", FIRST.parse::<WorkflowDocument>()?.to_mermaid());

    let stores = Stores::in_memory();
    let runtime = table.runtime(stores.clone())?;
    let given = json!({ "email": "ada@example.com" });
    let run = table.start(&runtime, "welcome", given).await?;
    run.settled().await?;
    let run_id = run.id().clone();

    // The user changes it while the run waits, and the service restarts.
    let greet = r#"{ "compute": "shout", "after": ["ask"] }"#;
    let look_up = r#"{ "tool": "find_customer", "input": { "object": { "email": { "from": "steps.ask.output" } } } }"#;
    let second = FIRST.replace(greet, look_up);
    println!("{}", json!(table.save(&second)));
    let first: WorkflowDocument = FIRST.parse()?;
    for change in first.changes(&second.parse()?) {
        println!("{change}");
    }
    runtime.shutdown().await;
    let runtime = table.runtime(stores)?;

    // The run goes on under the revision it began with.
    let run = runtime.open(&run_id).await?;
    let gate = run.gate("ask").await?;
    run.answer(&gate, GateAnswer::content("hello, ada")).await?;
    println!("{}", run.output::<String>().await?);
    let latest = registry().load(&second.parse()?)?;
    println!("new runs begin with {}", latest.hash());
    Ok(())
}
