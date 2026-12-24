//! What a runtime holds in memory of its runs, which nothing outside sees.

use std::time::Duration;

use tokio_util::sync::CancellationToken;

use super::sent::Sent;
use super::*;
use crate::agent::Agent;
use crate::event::InputId;
use crate::node::Removal;
use crate::testing::{say, Scripted};

/// Until the runtime holds nothing of any run.
async fn holds_nothing(runtime: &LocalRuntime) {
    let nothing = async {
        while runtime.inner.remembers() != [0; 3] {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(5), nothing).await;
    assert!(waited.is_ok(), "{:?}", runtime.inner.remembers());
}

#[tokio::test]
async fn nothing_is_held_of_a_run_at_rest_or_ended() {
    let model = Scripted::new((0..40).map(|_| say("ok")));
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let agent = Agent::new("a").conversation();
    let mut runs = Vec::new();
    for _ in 0..10 {
        let run = runtime.start(&agent, "hi").await.unwrap();
        run.send("more").await.unwrap();
        run.settled().await.unwrap();
        runs.push(run);
    }
    holds_nothing(&runtime).await;
    // But the very director each was started of, which it goes on with.
    assert_eq!(runtime.inner.held.started(), 10);
    for run in &runs {
        run.cancel("enough").await.unwrap();
        run.ended().await.unwrap();
    }
    holds_nothing(&runtime).await;
    assert_eq!(runtime.inner.held.started(), 0);
}

#[tokio::test]
async fn nothing_is_held_of_a_run_that_was_deleted() {
    let model = Scripted::new([say("ok")]);
    let runtime = LocalRuntime::builder().inference(model).build().unwrap();
    let run = runtime.start(&Agent::new("a"), "hi").await.unwrap();
    run.ended().await.unwrap();
    holds_nothing(&runtime).await;
    // Forgotten with all else that `Inner::forget` drops.
    let inner = &runtime.inner;
    let input_id = InputId::new("never-taken").unwrap();
    inner
        .mailbox
        .add(Sent::new(run.id().clone(), input_id, None, 0));
    assert_eq!(inner.remembers(), [0, 0, 1]);
    let stop = CancellationToken::new();
    let removed = runtime.node().remove(run.id(), &Removal::Run, &stop);
    removed.await.unwrap();
    assert_eq!(inner.remembers(), [0; 3]);
}

#[tokio::test]
async fn a_front_remembers_what_a_run_sent_no_longer_than_the_run_is_held() {
    let runs = crate::Runs::over(Stores::in_memory());
    let run = runs.start("chat", "hi").await.unwrap();
    let inner = run.inner().clone();
    for _ in 0..3 {
        run.send("more").await.unwrap();
    }
    let other = run.clone();
    drop(run);
    // That of one run is kept in one place.
    assert_eq!(inner.remembers(), [0, 0, 1]);
    drop(other);
    assert_eq!(inner.remembers(), [0; 3]);
}

#[tokio::test]
async fn no_two_runtimes_hold_runs_as_the_same_executor() {
    let one = LocalRuntime::builder().build().unwrap();
    let two = LocalRuntime::builder().build().unwrap();
    let names = [&one, &two].map(|runtime| {
        let node = runtime.node().executor_id().clone();
        [runtime.inner.name.clone(), node]
    });
    let names: std::collections::HashSet<_> = names.concat().into_iter().collect();
    assert_eq!(names.len(), 4);
}
