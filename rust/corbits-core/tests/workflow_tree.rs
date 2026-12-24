//! Workflows three deep in one runtime: what the lowest did is undone, or
//! said not to be, whoever above it is stopped and whatever code it is under.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use corbits_core::testing::tokio_clock;
use corbits_core::workflow::{Phase, Reading};
use corbits_core::{
    json, DirectorName, Failure, Flow, LocalRuntime, Run, RunReport, Shape, Stores, Tool, ToolName,
    ToolUse, Workflow,
};
use serde_json::Value;

type Do = ToolName<Value, Value>;
const DO: Do = ToolName::new("do");
const UNDO: Do = ToolName::new("undo");
const MIDDLE: DirectorName<Value, Value> = DirectorName::new("middle");
const LOWEST: DirectorName<Value, Value> = DirectorName::new("lowest");

/// What the tools did, and whether an undo of the lowest works.
#[derive(Clone, Default)]
struct World {
    did: Arc<Mutex<Vec<String>>>,
    is_broken: bool,
}

impl World {
    fn tools(&self) -> [Tool; 2] {
        [DO, UNDO].map(|name| {
            let world = self.clone();
            Tool::with_shape(name.as_str(), "", Shape::object(), move |used: ToolUse| {
                let of = used.call.arguments["of"].as_str().unwrap().to_string();
                let is_refused = world.is_broken && used.call.name == "undo" && of == "lowest";
                let did = format!("{} {of}", used.call.name);
                world.did.lock().unwrap().push(did);
                async move {
                    if is_refused {
                        return Err(Failure::new("cannot", "no"));
                    }
                    Ok(json!({}))
                }
            })
        })
    }

    fn undone(&self) -> Vec<String> {
        let did = self.did.lock().unwrap();
        let undone = did.iter().filter_map(|did| did.strip_prefix("undo "));
        undone.map(String::from).collect()
    }

    /// One that does its part, and then waits for its child or a message.
    fn level(&self, name: &'static str, child: Option<DirectorName<Value, Value>>) -> Workflow {
        let level = move |flow: Flow, _: Value| async move {
            let of = json!({ "of": name });
            let undo = flow.call_tool(UNDO, &of).once();
            flow.call_tool(DO, &of).undo(|_| undo).await?;
            match child {
                Some(child) => flow.child(child, &json!({})).await,
                None => flow.message().await.map(Value::from),
            }
        };
        Workflow::new(name, "1", level).tools(self.tools())
    }

    /// The highest of three, whose middle one is this.
    fn tree(&self, middle: Workflow) -> Workflow {
        let lowest = self.level("lowest", None);
        let highest = self.level("highest", Some(MIDDLE));
        highest.child(middle.child(lowest))
    }

    fn right(&self) -> Workflow {
        self.tree(self.level("middle", Some(LOWEST)))
    }

    /// The middle one does another thing first.
    fn changed(&self) -> Workflow {
        let middle = |flow: Flow, _: Value| async move {
            flow.call_tool(DO, &json!({ "of": "changed" }))
                .named("changed")
                .await
        };
        self.tree(Workflow::new("middle", "2", middle).tools(self.tools()))
    }
}

/// Makes runtimes over one store, one after another.
fn runtimes() -> impl Fn(Workflow) -> LocalRuntime {
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    move |holds| {
        let runtime = LocalRuntime::builder().stores(stores.clone());
        let runtime = runtime.clock(clock.clone()).director(holds);
        runtime.build().unwrap()
    }
}

/// The run of this one's only child.
async fn child_of(runtime: &LocalRuntime, run: &Run) -> Run {
    tokio::time::sleep(Duration::from_secs(1)).await;
    let state = run.state().await.unwrap();
    let id = state.children.keys().next().expect("it has a child");
    runtime.open(id).await.unwrap()
}

async fn reading(run: &Run) -> Reading {
    Reading::of(&run.events().await.unwrap()).unwrap()
}

fn code(report: &RunReport) -> Option<&str> {
    report.error.as_ref().and_then(Failure::code)
}

#[tokio::test(start_paused = true)]
async fn a_stop_undoes_all_three_from_below_though_the_middle_one_is_parked() {
    let world = World::default();
    let runtime = runtimes();
    let old = runtime(world.right());
    let run = old.start(&world.right(), json!({})).await.unwrap();
    let id = run.id().to_string();
    let middle = child_of(&old, &run).await;
    let middle = middle.id().to_string();
    tokio::time::sleep(Duration::from_secs(1)).await;
    old.shutdown().await;

    let new = runtime(world.changed());
    let middle = new.open(&middle).await.unwrap();
    middle.signal("any", 1).await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(reading(&middle).await.phase, Phase::Parked);

    let run = new.open(&id).await.unwrap();
    run.stop("enough").await.unwrap();
    assert_eq!(code(&run.ended().await.unwrap()), Some("stopped"));
    assert_eq!(world.undone(), ["lowest", "middle", "highest"]);
}

#[tokio::test(start_paused = true)]
async fn what_the_lowest_could_not_undo_leaves_those_above_it_in_doubt() {
    let world = World {
        is_broken: true,
        ..World::default()
    };
    let runtime = runtimes()(world.right());
    let run = runtime.start(&world.right(), json!({})).await.unwrap();
    let middle = child_of(&runtime, &run).await;
    let lowest = child_of(&runtime, &middle).await;
    lowest.stop("enough").await.unwrap();
    assert_eq!(code(&run.ended().await.unwrap()), Some("not-undone"));
    assert_eq!(reading(&lowest).await.owed, ["do"]);
    assert_eq!(reading(&middle).await.doubted, ["lowest"]);
    assert_eq!(reading(&run).await.doubted, ["middle"]);
    assert_eq!(world.undone(), ["lowest", "middle", "highest"]);
}
