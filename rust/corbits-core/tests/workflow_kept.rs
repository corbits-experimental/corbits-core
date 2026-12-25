//! What a kept function leaves when it is dropped: its guards run wherever
//! that is, on the thread of whoever ends a run or a runtime, or of nobody.
//! Rust ends the process when a second one panics, so each test has two.

use std::cell::RefCell;
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Waker};
use std::thread;

use corbits_core::testing::TestRun;
use corbits_core::workflow::first;
use corbits_core::{
    Director, Failure, Flow, LocalRuntime, RunStatus, Shape, Tool, ToolName, ToolUse, Workflow,
};
use serde_json::{json, Value};

const TIDY: ToolName<Value, Value> = ToolName::new("tidy");

fn tidy() -> Tool {
    Tool::with_shape(TIDY.as_str(), "", Shape::object(), |_: ToolUse| async {
        Ok::<_, Failure>(json!({}))
    })
}

/// Asks for a step as it is dropped, which nobody can answer any more.
struct Asks(Flow, Arc<AtomicUsize>);

impl Drop for Asks {
    fn drop(&mut self) {
        let mut step = Box::pin(self.0.call_tool(TIDY, &json!({})));
        let polled = step.as_mut().poll(&mut Context::from_waker(Waker::noop()));
        assert!(polled.is_pending());
        self.1.fetch_add(1, Ordering::SeqCst);
    }
}

/// One whose guards ask for steps, and how many of those were dropped.
fn guarded() -> (Workflow, Arc<AtomicUsize>) {
    let dropped = Arc::new(AtomicUsize::new(0));
    let count = dropped.clone();
    let guarded = move |flow: Flow, (): ()| {
        let count = count.clone();
        async move {
            let _one = Asks(flow.clone(), count.clone());
            let _two = Asks(flow.clone(), count);
            flow.message().await
        }
    };
    (Workflow::new("t", "1", guarded).tool(tidy()), dropped)
}

#[test]
fn a_guard_of_a_kept_function_asks_for_nothing_when_it_is_dropped() {
    let (workflow, dropped) = guarded();
    let mut run = TestRun::start(workflow.clone(), ());
    let written = run.events().len();
    let before = dropped.load(Ordering::SeqCst);
    workflow.forget_runs();
    assert_eq!(dropped.load(Ordering::SeqCst), before + 2);
    assert_eq!(run.events().len(), written);
    run.send("done");
    assert_eq!(run.output(), Ok("done".to_string()));
    assert_eq!(run.tool_calls().len(), 0);
}

#[test]
fn nor_when_its_run_is_stopped_or_cancelled() {
    for end in [TestRun::stop, TestRun::cancel] {
        let (workflow, dropped) = guarded();
        let mut run = TestRun::start(workflow, ());
        let before = dropped.load(Ordering::SeqCst);
        end(&mut run, "enough");
        assert!(dropped.load(Ordering::SeqCst) >= before + 2);
        assert_ne!(run.report().status, RunStatus::Running);
        assert_eq!(run.tool_calls().len(), 0);
    }
}

#[test]
fn a_thread_that_ends_drops_the_workflow_it_holds() {
    thread_local! {
        static HELD: RefCell<Option<Workflow>> = const { RefCell::new(None) };
    }
    async fn waits(flow: Flow, (): ()) -> Result<Value, Failure> {
        let both = [(); 2].map(|()| flow.call_tool(TIDY, &json!({})));
        first(both).await.1
    }
    let ended = thread::spawn(|| {
        // Before the crate's own, so that it is dropped after them.
        HELD.with_borrow(|held| assert!(held.is_none()));
        let workflow = Workflow::new("t", "1", waits).tool(tidy());
        drop(TestRun::start(workflow.clone(), ()));
        HELD.set(Some(workflow));
    });
    ended.join().unwrap();
}

/// Has a task of tokio's do what a drop cannot wait for.
struct Spawns(Arc<AtomicUsize>);

impl Drop for Spawns {
    fn drop(&mut self) {
        let done = self.0.clone();
        tokio::spawn(async move { done.fetch_add(1, Ordering::SeqCst) });
    }
}

#[test]
fn a_guard_that_spawns_a_task_has_its_runtime_on_any_thread() {
    let done = Arc::new(AtomicUsize::new(0));
    let count = done.clone();
    let spawns = move |flow: Flow, (): ()| {
        let (one, two) = (Spawns(count.clone()), Spawns(count.clone()));
        async move {
            let _both = (one, two);
            flow.message().await
        }
    };
    let workflow = Workflow::new("t", "1", spawns);
    let tokio = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let _runtime = tokio.block_on(async {
        let runtime = LocalRuntime::builder().build().unwrap();
        let run = runtime.start(&workflow, ()).await.unwrap();
        run.settled().await.unwrap();
        runtime
    });
    assert_eq!(done.load(Ordering::SeqCst), 0);
    // As the thread does that looks for what was not heard of for long.
    thread::scope(|on| on.spawn(|| workflow.forget_runs()).join().unwrap());
    tokio.block_on(async {
        while done.load(Ordering::SeqCst) < 2 {
            tokio::task::yield_now().await;
        }
    });
}

/// Says so as it is dropped.
struct Says(&'static str, Arc<Mutex<Vec<&'static str>>>);

impl Drop for Says {
    fn drop(&mut self) {
        self.1.lock().unwrap().push(self.0);
    }
}

#[test]
fn what_a_function_captured_outlives_the_runs_kept_of_it() {
    let dropped = Arc::new(Mutex::new(Vec::new()));
    let captured = Says("captured", dropped.clone());
    let kept = move |flow: Flow, (): ()| {
        let run = Says("run", captured.1.clone());
        async move {
            let _run = run;
            flow.message().await
        }
    };
    let run = TestRun::start(Workflow::new("t", "1", kept), ());
    dropped.lock().unwrap().clear();
    drop(run);
    assert_eq!(*dropped.lock().unwrap(), ["run", "captured"]);
}
