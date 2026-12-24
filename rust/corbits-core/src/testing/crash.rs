//! A process that dies at a place of a test's choosing, and another that
//! goes on with its runs.

use std::collections::HashSet;
use std::future::{pending, Future};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::tokio_clock;
use crate::director::Director;
use crate::event::kind::{awaits_input, MESSAGE_AWAITED};
use crate::event::{Event, Failure, Id, IsoTime, NewInput};
use crate::local::{LocalRuntime, LocalRuntimeBuilder, Run, RuntimeError};
use crate::ports::stores::Stores;
use crate::ports::{
    Abandoned, AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Holder,
    Inbox, Lease, ListRunsRequest, Listening, LogStore, NodeInbox, NodeLease, NodeLog, PortCall,
    PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest, RenewResult, RunsPage,
    Waiting, WaitingRequest,
};
use crate::readers::{children_to_look_up, open_gates};
use crate::report::{is_settled, RunReport};
use crate::state::RunStatus;

const HOUR: Duration = Duration::from_secs(3600);
/// How often a person who is at something is looked in on, and how many looks
/// in a row find that the run waits for them alone before the test is over.
const LOOK: Duration = HOUR;
const LOOKS: u32 = 6;

/// Where a process dies: at an append of events, counted from 1 over all
/// its logs, with the events written or not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiesAt {
    /// What the append says was done and is not in the log.
    Before(u64),
    /// The append is in the log, and nothing it asks for was done.
    After(u64),
}

/// The stores as a process that dies sees them: once it is dead, none of
/// what it asks reaches them, the return of its lease included.
#[derive(Clone)]
struct Dying {
    stores: Stores,
    at: DiesAt,
    appends: Arc<AtomicU64>,
    dead: CancellationToken,
}

impl Dying {
    async fn alive(&self) {
        if self.dead.is_cancelled() {
            pending::<()>().await;
        }
    }

    fn stores(&self) -> Stores {
        Stores {
            blobs: self.stores.blobs.clone(),
            ..Stores::new(self.clone(), self.clone(), self.clone())
        }
    }

    async fn die(&self) {
        self.dead.cancel();
        pending::<()>().await;
    }
}

#[async_trait]
impl LogStore for Dying {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.alive().await;
        if req.events.is_empty() {
            return self.stores.log.append(req).await;
        }
        let nth = self.appends.fetch_add(1, Ordering::SeqCst) + 1;
        if self.at == DiesAt::Before(nth) {
            self.die().await;
        }
        let answer = self.stores.log.append(req).await;
        if self.at == DiesAt::After(nth) {
            self.die().await;
        }
        answer
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.alive().await;
        self.stores.log.read(req).await
    }
}

#[async_trait]
impl NodeLog for Dying {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.alive().await;
        self.stores.log.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.alive().await;
        self.stores.log.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.alive().await;
        self.stores.log.delete(run_id).await
    }
}

#[async_trait]
impl Lease for Dying {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.alive().await;
        self.stores.lease.acquire(req).await
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.alive().await;
        self.stores.lease.renew(req).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        self.alive().await;
        self.stores.lease.release(req).await
    }
}

#[async_trait]
impl NodeLease for Dying {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        self.alive().await;
        self.stores.lease.abandoned(req).await
    }

    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        self.alive().await;
        self.stores.lease.holder(run_id).await
    }

    fn listen(&self) -> Listening<'_> {
        self.stores.lease.listen()
    }
}

#[async_trait]
impl Inbox for Dying {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.alive().await;
        self.stores.inbox.pull(req).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.alive().await;
        self.stores.inbox.ack(req).await
    }
}

#[async_trait]
impl NodeInbox for Dying {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), Failure>> {
        self.alive().await;
        self.stores.inbox.push(run_id, input, not_before).await
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        self.alive().await;
        self.stores.inbox.waiting(req).await
    }

    fn listen(&self) -> Listening<'_> {
        self.stores.inbox.listen()
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.alive().await;
        self.stores.inbox.delete(run_id).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.alive().await;
        self.stores.inbox.close(run_id).await
    }
}

/// Starts a run in one runtime that dies at `at`, and has a second one of
/// the same stores take it over once the lease of the first ran out.
/// `person` does what callers do, in either, and may return before the run
/// has ended. `None` when the run was over before the process was to die:
/// every place was tried.
///
/// Use it under `#[tokio::test(start_paused = true)]`.
///
/// # Panics
///
/// When a runtime refuses the run, and when it waits for what `person` did not
/// send: it says what. That is where nothing in the run is due by itself, once
/// `person` returned or has let six hours of the clock's go by.
pub async fn crash<D, F, Fut>(
    at: DiesAt,
    runtime: impl Fn() -> LocalRuntimeBuilder,
    director: &D,
    input: impl Serialize + Clone,
    person: F,
) -> Option<(RunReport, Vec<Event>)>
where
    D: Director + Clone + 'static,
    F: Fn(Run) -> Fut,
    Fut: Future<Output = ()>,
{
    const RUN: &str = "run-1";
    let clock = tokio_clock("2026-03-02T09:00:00Z");
    let stores = Stores::in_memory_at(&clock);
    let dead = CancellationToken::new();
    let dying = Dying {
        stores: stores.clone(),
        at,
        appends: Arc::default(),
        dead: dead.clone(),
    };
    {
        let first = runtime().clock(clock.clone()).stores(dying.stores());
        let first = first.build().expect("a runtime");
        let lives = async {
            let run = first.start(director, input.clone()).run_id(RUN).await;
            let run = run.expect("a run");
            // It may die long after the last thing a caller does.
            to_its_end(&first, &run, person(run.clone())).await;
        };
        tokio::select! {
            biased;
            () = dead.cancelled() => {}
            () = lives => return None,
        }
    }
    let second = runtime().clock(clock).stores(stores);
    let second = second
        .director(director.clone())
        .build()
        .expect("a runtime");
    let run = match second.open(RUN).await {
        Ok(run) => run,
        // It died before the run was in any log.
        Err(why) if why.code() == Some("no-such-run") => loop {
            match second.start(director, input.clone()).run_id(RUN).await {
                Ok(run) => break run,
                // The dead one's lease on it has yet to run out.
                Err(why) if why.code() == Some("run-busy") => {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                Err(why) => panic!("{why}"),
            }
        },
        Err(why) => panic!("{why}"),
    };
    let report = to_its_end(&second, &run, person(run.clone())).await;
    Some((report, run.events().await.expect("a log")))
}

/// The run's end, once the person has done what they do.
async fn to_its_end(
    runtime: &LocalRuntime,
    run: &Run,
    person: impl Future<Output = ()>,
) -> RunReport {
    tokio::pin!(person);
    let mut looks = 0;
    while looks < LOOKS {
        tokio::select! {
            biased;
            () = &mut person => break,
            () = tokio::time::sleep(LOOK) => {}
        }
        let report = run.report().await.expect("a report");
        let rests = is_settled(report.status, report.waiting_on);
        let rests = rests && !is_due(runtime, run).await;
        looks = if rests { looks + 1 } else { 0 };
    }
    loop {
        let report = match run.settled().await {
            // Said once of what they sent, such as a second answer.
            Err(RuntimeError::Refused(_)) => continue,
            report => report.expect("a report"),
        };
        if !matches!(report.status, RunStatus::Pending | RunStatus::Running) {
            return report;
        }
        assert!(
            is_due(runtime, run).await,
            "the run still waits for {}, and the person did not answer",
            awaited(run, &report).await
        );
        tokio::time::sleep(HOUR).await;
    }
}

/// Whether the clock alone moves the run on, or one it started.
async fn is_due(runtime: &LocalRuntime, run: &Run) -> bool {
    let mut seen = HashSet::from([run.id().clone()]);
    let mut left = vec![run.clone()];
    while let Some(run) = left.pop() {
        let state = run.state().await.expect("a state");
        let timers = state.timers.iter().any(|timer| !timer.fired);
        let expires = open_gates([&state])
            .iter()
            .any(|gate| gate.expires_at.is_some());
        if timers || expires {
            return true;
        }
        for child in children_to_look_up(&state) {
            if seen.insert(child.clone()) {
                left.extend(runtime.open(child.as_str()).await.ok());
            }
        }
    }
    false
}

/// What the run waits for, where only a caller can send it.
async fn awaited(run: &Run, report: &RunReport) -> String {
    if let [gate, ..] = &report.gates[..] {
        return format!("an answer at gate {}", gate.gate_id);
    }
    let state = run.state().await.expect("a state");
    let mut awaited = state.signals.awaited.iter().map(|wait| &*wait.signal_name);
    match awaited.next() {
        Some(MESSAGE_AWAITED) | None => "a message".into(),
        Some(name) => match name.strip_prefix("input.").filter(|_| awaits_input(name)) {
            Some(input) => format!("input {input}"),
            None => format!("signal {name}"),
        },
    }
}
