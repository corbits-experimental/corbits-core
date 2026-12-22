//! A run of the demo agent on the memory ports.

use std::sync::Arc;

use interchange::demo::{Agent, EchoTools, ScriptedModel};
use interchange::director::Directors;
use interchange::event::decision::RunStarted;
use interchange::event::shapes::Trigger;
use interchange::event::text::NonEmpty;
use interchange::event::{Event, Id, Name};
use interchange::executor::{Executor, ExecutorOptions, RunOutcome, StartResult};
use interchange::ports::driven::DrivenPorts;
use interchange::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use interchange::ports::{LogStore, ReadRequest};
use serde_json::json;

/// The agent asks the model, runs the tool it asks for, and replies; the
/// run's log.
pub async fn completes() -> Vec<Event> {
    let log_store = Arc::new(MemoryLogStore::default());
    let mut options = ExecutorOptions::new(
        Name::new("executor-a").unwrap(),
        log_store.clone(),
        Arc::new(MemoryLease::default()),
        Arc::new(MemoryInbox::default()),
    );
    options.driven = DrivenPorts::default()
        .with("inference", Arc::new(ScriptedModel))
        .with("tools", Arc::new(EchoTools));
    options.directors = Arc::new(Directors::new(vec![Arc::new(Agent)]));
    let executor = Executor::new(options);
    let run_id = Id::new("run-completes").unwrap();
    let duty = RunStarted {
        director_ref: Name::new("demo/agent").unwrap(),
        trigger: Trigger {
            kind: NonEmpty::new("chat").unwrap(),
            payload: json!({ "text": "hello" }),
        },
        director_hash: None,
        principal: None,
        sigs: None,
        labels: None,
        pool: None,
        schedule_to_start_ms: None,
    };
    let started = executor.start(&run_id, duty).await.unwrap();
    assert_eq!(started, StartResult::Started);
    let run = executor.run(&run_id).await.unwrap();
    assert_eq!(run.status, RunOutcome::Done);
    let read = ReadRequest {
        run_id,
        from_seq: None,
        limit: None,
    };
    log_store.read(read).await.unwrap()
}
