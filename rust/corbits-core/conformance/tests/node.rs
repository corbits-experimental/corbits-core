//! A node over the memory stores, by the library's own types.

mod support;

use std::sync::Arc;

use corbits_core::blobs::store::MemoryBlobs;
use corbits_core::event::{Id, Name};
use corbits_core::node::duties::StartDuty;
use corbits_core::node::{Node, NodeError, Removal, StartResult};
use corbits_core::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use corbits_core::ports::NodeLog;
use serde_json::json;
use tokio_util::sync::CancellationToken;

fn duty(run_id: &Id) -> StartDuty {
    let started = json!({
        "directorRef": "demo", "trigger": { "type": "manual", "payload": "a payload" },
    });
    StartDuty {
        run_id: run_id.clone(),
        started: serde_json::from_value(started).unwrap(),
    }
}

#[tokio::test]
async fn a_node_starts_a_run_once_and_keeps_it_while_it_is_live() {
    let stop = CancellationToken::new();
    let log = Arc::new(MemoryLogStore::default());
    let blobs = Arc::new(MemoryBlobs::default());
    let node = Node::new(
        Name::new("node").unwrap(),
        log.clone(),
        Arc::new(MemoryLease::default()),
        Arc::new(MemoryInbox::default()),
        Some(blobs.clone()),
    )
    .spill_over(0);
    let run_id = Id::new("run-1").unwrap();
    let started = node.start_duty(&duty(&run_id), &stop).await.unwrap();
    assert_eq!(started, StartResult::Started);
    assert_eq!(blobs.count(&run_id), 1);
    let again = node.start_duty(&duty(&run_id), &stop).await.unwrap();
    assert_eq!(again, StartResult::Exists);
    assert_eq!(blobs.count(&run_id), 1);

    // It is live until it ends, and no executor is there to end it: its
    // cancel waits the node's bound out.
    let live = node.remove(&run_id, &Removal::Run, &stop).await;
    let NodeError::Refused(live) = live.unwrap_err() else {
        panic!("not refused");
    };
    assert_eq!(live.code(), Some("run-live"));
    let cancel = json!({
        "kind": "input.cancel",
        "data": { "inputId": "c1", "origin": "operator", "reason": "enough" },
    });
    node.push_input(&run_id, cancel, None, &stop).await.unwrap();
    let look = node.settle(&run_id, &stop).await.unwrap();
    assert!(!look.ended && look.due_in_ms.is_some_and(|ms| ms > 0));

    let stopped = CancellationToken::new();
    stopped.cancel();
    let aborted = node
        .start_duty(&duty(&Id::new("run-2").unwrap()), &stopped)
        .await;
    assert!(aborted.is_err());
    assert_eq!(log.head(&run_id).await.unwrap(), 1);
}
