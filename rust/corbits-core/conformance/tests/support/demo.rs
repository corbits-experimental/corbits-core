//! A run of the demo agent on the memory ports.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;

use super::agent::{Agent, EchoTools, ScriptedModel};
use corbits_core::director::Directors;
use corbits_core::event::decision::RunStarted;
use corbits_core::event::shapes::Trigger;
use corbits_core::event::text::NonEmpty;
use corbits_core::event::{Event, Failure, Id, Name, NewInput, Op};
use corbits_core::executor::{Executor, ExecutorOptions, RunOutcome};
use corbits_core::node::drive::Node;
use corbits_core::node::duties::StartDuty;
use corbits_core::node::start::StartResult;
use corbits_core::ports::driven::{DrivenPort, DrivenPorts, PortContext};
use corbits_core::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use corbits_core::ports::{LogStore, NodeInbox, ReadRequest, WaitingRequest};
use corbits_core::state::RunStatus;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

/// The agent asks the model, runs the tool it asks for, and replies; the
/// run's log.
pub async fn completes() -> Vec<Event> {
    run(|driven, _| driven).await
}

/// The same, with a message that comes while a call of `port` is answered.
pub async fn interrupted(port: &'static str, answers: Arc<dyn DrivenPort>) -> Vec<Event> {
    run(|driven, inbox| {
        let interrupting = Interrupting {
            answers,
            inbox,
            message: Mutex::new(Some("wait")),
        };
        driven.with(port, Arc::new(interrupting))
    })
    .await
}

/// A port whose first call is answered only once a message is in the log.
struct Interrupting {
    answers: Arc<dyn DrivenPort>,
    inbox: Arc<MemoryInbox>,
    message: Mutex<Option<&'static str>>,
}

#[async_trait]
impl DrivenPort for Interrupting {
    async fn call(&self, op: Op, input: Value, context: PortContext) -> Result<Value, Failure> {
        let message = self.message.lock().unwrap().take();
        if let Some(text) = message {
            let input = json!({ "kind": "input.message", "data": {
                "inputId": "message-1", "message": { "content": text },
            } });
            let input = NewInput::new(input).unwrap();
            let run_id = &context.run_id;
            self.inbox.push(run_id, input, None).await.unwrap().unwrap();
            // It is acked once the log holds it.
            let waiting = json!({ "limit": 1 });
            let waiting: WaitingRequest = serde_json::from_value(waiting).unwrap();
            while !self
                .inbox
                .waiting(waiting.clone())
                .await
                .unwrap()
                .is_empty()
            {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
        self.answers.call(op, input, context).await
    }
}

async fn run(ports: impl FnOnce(DrivenPorts, Arc<MemoryInbox>) -> DrivenPorts) -> Vec<Event> {
    let log_store = Arc::new(MemoryLogStore::default());
    let (lease, inbox) = (
        Arc::new(MemoryLease::default()),
        Arc::new(MemoryInbox::default()),
    );
    let node = Node::new(
        Name::new("node").unwrap(),
        log_store.clone(),
        lease.clone(),
        inbox.clone(),
        None,
    );
    let name = Name::new("executor-a").unwrap();
    let mut options = ExecutorOptions::new(name, log_store.clone(), lease, inbox.clone());
    let driven = DrivenPorts::default()
        .with("inference", Arc::new(ScriptedModel))
        .with("tools", Arc::new(EchoTools));
    options.directors = Arc::new(Directors::new(vec![Arc::new(Agent)]).unwrap());
    options.driven = ports(driven, inbox);
    let executor = Executor::new(options);
    let run_id = Id::new("run-completes").unwrap();
    let trigger = Trigger {
        kind: NonEmpty::new("chat").unwrap(),
        payload: json!({ "text": "hello" }),
    };
    let started = RunStarted::new(Name::new("demo/agent").unwrap(), trigger);
    let duty = StartDuty {
        run_id: run_id.clone(),
        started,
    };
    let answer = node.start_duty(&duty, &CancellationToken::new()).await;
    assert_eq!(answer.unwrap(), StartResult::Started);
    let run = executor.run(&run_id).await.unwrap();
    assert_eq!(run.status, RunOutcome::Done(RunStatus::Completed));
    log_store.read(ReadRequest::new(run_id)).await.unwrap()
}
