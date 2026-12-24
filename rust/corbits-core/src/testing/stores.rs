//! What a runtime relies on of the stores it is given, asked of any.

use std::future::Future;
use std::num::NonZeroU64;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::blobs::store::{blob_name, BlobPart, ByteRange, Deleting, PutError};
use crate::event::{Id, IsoTime, Name, NewEvent, NewInput};
use crate::node::drive::random_id;
use crate::ports::stores::Stores;
use crate::ports::{
    AckRequest, AcquireRequest, AcquireResult, AppendError, AppendRequest, ListRunsRequest,
    PortCall, PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest, RenewResult,
    WaitingRequest,
};
use crate::time::{instant_ms, iso_ms, system_clock};

/// How long a store has to do what comes with time.
const PATIENCE: Duration = Duration::from_secs(5);
/// A lease no check outlives, and one that runs out at once.
const LONG: u64 = 600_000;
const SHORT: u64 = 50;

/// Asks of stores you wrote what a runtime asks of them: that a run has one
/// holder and an earlier one writes nothing more, that a log is written whole
/// or not at all, that an input is taken once, and the rest of what
/// [`ports`](crate::ports) says of each store.
///
/// `open` opens the stores as a process does that starts, so each it answers
/// is over the same data. It is called three times. The runs written have ids
/// of their own, so the data may hold others; what is written stays there,
/// but for what the check deletes. Use a database made for tests, and a test
/// whose tokio clock is not paused: a store that asks a network or a disk
/// takes real time, which a paused clock does not wait for.
///
/// ```
/// use corbits_core::testing::check_stores;
/// use corbits_core::Stores;
///
/// # #[tokio::main(flavor = "current_thread")] async fn main() {
/// let shared = Stores::in_memory();
/// check_stores(|| async { shared.clone() }).await;
/// # }
/// ```
///
/// Blobs are checked where the stores have them. What only a crash of the
/// store's own shows, such as whether what it answered is on the disk, is
/// yours to test.
///
/// # Panics
///
/// With every promise that is not kept, a line each.
pub async fn check_stores<F: Future<Output = Stores>>(open: impl Fn() -> F) {
    let (one, two) = (open().await, open().await);
    let mut all: [Promises; 6] = Default::default();
    let [leases, abandoned, log, runs, inbox, blobs] = &mut all;
    let called = tokio::join!(
        check_leases(&one, &two, leases),
        check_abandoned(&one, &two, abandoned),
        check_log(&one, &two, log),
        check_runs(&one, &two, runs),
        check_inbox(&one, &two, inbox),
        check_blobs(&one, &two, blobs),
    );
    let called = [
        ("lease", called.0),
        ("lease", called.1),
        ("log", called.2),
        ("log", called.3),
        ("inbox", called.4),
        ("blobs", called.5),
    ];
    let mut later = Promises::default();
    let opened_later = check_opened_later(&one, &open().await, &mut later).await;
    let mut broken = Vec::new();
    for ((store, called), promises) in called.into_iter().zip(all) {
        broken.extend(promises.0);
        broken.extend(
            called
                .err()
                .map(|why| format!("{store}: a call failed: {why}")),
        );
    }
    broken.extend(later.0);
    let failed = opened_later.err();
    broken.extend(failed.map(|why| format!("opened later: a call failed: {why}")));
    assert!(
        broken.is_empty(),
        "the stores break what a runtime relies on:\n  - {}",
        broken.join("\n  - ")
    );
}

/// The promises a store broke.
#[derive(Default)]
struct Promises(Vec<String>);

impl Promises {
    fn keeps(&mut self, kept: bool, promise: &str) {
        if !kept {
            self.0.push(promise.into());
        }
    }
}

fn above_0(n: u64) -> NonZeroU64 {
    NonZeroU64::new(n).unwrap_or(NonZeroU64::MIN)
}

/// Runs out once a store had its time, by the clock of the tests' tokio and
/// by the machine's: a store may go by either, and the first may be paused.
struct Waited(Instant, tokio::time::Instant);

impl Waited {
    fn from_now() -> Self {
        Self(Instant::now(), tokio::time::Instant::now())
    }

    /// Waits a little, or answers false when there was time enough.
    async fn more(&self) -> bool {
        let goes_on = self.0.elapsed() < PATIENCE || self.1.elapsed() < PATIENCE;
        if goes_on {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        goes_on
    }
}

/// Asks until the answer is one looked for, and answers the last.
async fn soon<T, F: Future<Output = PortCall<T>>>(
    ask: impl Fn() -> F,
    is_it: impl Fn(&T) -> bool,
) -> PortCall<T> {
    let waited = Waited::from_now();
    loop {
        let answer = ask().await?;
        if is_it(&answer) || !waited.more().await {
            return Ok(answer);
        }
    }
}

/// Whether a wait for a change ends.
async fn hears(change: impl Future<Output = PortCall<()>>) -> PortCall<bool> {
    let waited = Waited::from_now();
    tokio::pin!(change);
    loop {
        tokio::select! {
            biased;
            heard = &mut change => return heard.map(|()| true),
            goes_on = waited.more() => if !goes_on {
                return Ok(false);
            },
        }
    }
}

async fn acquire(stores: &Stores, run: &Id, who: &str, ttl_ms: u64) -> PortCall<AcquireResult> {
    let who = Name::new(who).expect("a name");
    let request = AcquireRequest::new(run.clone(), who, above_0(ttl_ms));
    stores.lease.acquire(request).await
}

/// The number of a lease taken anew, 0 and a broken promise for none.
async fn lease(
    stores: &Stores,
    run: &Id,
    who: &str,
    ttl_ms: u64,
    said: &mut Promises,
) -> PortCall<u64> {
    let answer = acquire(stores, run, who, ttl_ms).await?;
    if let AcquireResult::Acquired { lease, .. } = answer {
        said.keeps(lease > 0, "lease: leases are numbered from 1");
        return Ok(lease.max(1));
    }
    said.keeps(
        false,
        "lease: a run that nobody holds is leased to who asks",
    );
    Ok(1)
}

async fn release(stores: &Stores, request: ReleaseRequest) -> PortCall<bool> {
    let answer = stores.lease.release(request).await?;
    Ok(answer == ReleaseResult::Released)
}

/// One holder at a time, each lease above the last.
async fn check_leases(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let run = random_id();
    let first = lease(one, &run, "one", LONG, said).await?;
    let other = acquire(two, &run, "two", LONG).await?;
    let is_ones = matches!(&other, AcquireResult::Held { held_by } if held_by.as_str() == "one");
    said.keeps(
        is_ones,
        "lease: a run that is held is leased to no other process, which is told who holds it",
    );
    let held = two.lease.holder(&run).await?;
    let until = held.as_ref().and_then(|held| instant_ms(&held.expires_at));
    said.keeps(
        held.is_some_and(|held| held.executor_id.as_str() == "one" && held.lease == first),
        "lease: `holder` answers who holds a run, and under which lease",
    );
    let renew = |lease, ttl| RenewRequest::new(run.clone(), lease, above_0(ttl));
    let renewed = one.lease.renew(renew(first, 2 * LONG)).await?;
    let now_until = match &renewed {
        RenewResult::Renewed { expires_at } => instant_ms(expires_at),
        RenewResult::Lost => None,
    };
    said.keeps(
        now_until > until,
        "lease: a holder that renews keeps the run for as long as it asks",
    );
    let given = ReleaseRequest::new(run.clone(), first);
    said.keeps(
        release(one, given.clone()).await? && release(one, given.clone()).await?,
        "lease: the last lease is given back, and again with the same answer",
    );
    said.keeps(
        two.lease.holder(&run).await?.is_none(),
        "lease: nobody holds a run that was given back",
    );
    let second = lease(two, &run, "two", LONG, said).await?;
    said.keeps(
        second > first,
        "lease: each lease of a run is above those before, given back or not",
    );
    said.keeps(
        !release(one, given.clone().retire(true)).await?
            && one.lease.renew(renew(first, LONG)).await? == RenewResult::Lost
            && two.lease.holder(&run).await?.is_some(),
        "lease: an earlier lease is `Lost` to who renews it or gives it back, and changes nothing",
    );
    release(two, ReleaseRequest::new(run.clone(), second).retire(true)).await?;
    said.keeps(
        acquire(one, &run, "one", LONG).await? == AcquireResult::Retired,
        "lease: a run given back to `retire` is never leased again",
    );
    Ok(())
}

/// What is told of the runs that nobody goes on with.
async fn check_abandoned(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let (left, ran_out) = (random_id(), random_id());
    let of = |run: &Id| two.lease.abandoned(WaitingRequest::only(run.clone()));
    let first = lease(one, &left, "one", LONG, said).await?;
    said.keeps(
        of(&left).await?.is_empty(),
        "lease: a run that is held is not `abandoned`",
    );
    let heard = two.lease.listen();
    release(
        one,
        ReleaseRequest::new(left.clone(), first).unfinished(true),
    )
    .await?;
    said.keeps(
        hears(heard).await?,
        "lease: `listen` ends once a run is given back `unfinished`, in another process too",
    );
    let rows = soon(
        || of(&left),
        |rows| rows.iter().any(|row| row.waited_ms > 0),
    )
    .await?;
    said.keeps(
        matches!(&rows[..], [row] if row.run_id == left && row.lease == first && row.waited_ms > 0),
        "lease: a run given back `unfinished` is `abandoned`, with its last lease and for how long",
    );

    let heard = two.lease.listen();
    let short = lease(one, &ran_out, "one", SHORT, said).await?;
    said.keeps(
        hears(heard).await?,
        "lease: `listen` ends once a lease runs out",
    );
    let rows = soon(|| of(&ran_out), |rows| !rows.is_empty()).await?;
    said.keeps(
        !rows.is_empty(),
        "lease: a run whose lease ran out is `abandoned`",
    );
    let everyone = two.lease.abandoned(WaitingRequest::new(above_0(100_000)));
    let ours = everyone.await?.into_iter().map(|row| row.run_id);
    said.keeps(
        ours.filter(|run| [&left, &ran_out].contains(&run))
            .eq([left.clone(), ran_out.clone()]),
        "lease: `abandoned` answers each run once, the longest abandoned first",
    );
    let renewed = one
        .lease
        .renew(RenewRequest::new(ran_out.clone(), short, above_0(LONG)));
    said.keeps(
        renewed.await? == RenewResult::Lost,
        "lease: a lease that ran out is not renewed, though nobody took the run since",
    );
    let next = lease(two, &ran_out, "two", LONG, said).await?;
    said.keeps(
        next > short,
        "lease: a run whose lease ran out is leased anew, under a higher number",
    );
    said.keeps(
        of(&ran_out).await?.is_empty(),
        "lease: a run that someone took up is `abandoned` no longer",
    );
    release(two, ReleaseRequest::new(ran_out.clone(), next)).await?;
    said.keeps(
        of(&ran_out).await?.is_empty(),
        "lease: a run given back with nothing left to do is not `abandoned`",
    );
    let again = lease(one, &left, "one", LONG, said).await?;
    release(one, ReleaseRequest::new(left, again)).await?;
    Ok(())
}

/// An event of `run`, its id told by `nth`.
fn event(run: &Id, lease: u64, nth: u64, kind: &str, data: &Value) -> NewEvent {
    serde_json::from_value(json!({
        "v": 1, "runId": run, "id": format!("e-{nth}"),
        "at": "2026-01-01T00:00:00.000Z", "actor": { "executorId": "check", "lease": lease },
        "kind": kind, "data": data,
    }))
    .expect("an event")
}

fn started(run: &Id, lease: u64, nth: u64) -> NewEvent {
    let data = json!({
        "directorRef": "demo/check",
        "trigger": { "type": "manual", "payload": nth },
        "labels": { "run": run },
    });
    event(run, lease, nth, "run.started", &data)
}

async fn append(
    stores: &Stores,
    run: &Id,
    lease: u64,
    expected: u64,
    events: Vec<NewEvent>,
) -> PortCall<Result<u64, AppendError>> {
    let request = AppendRequest::new(run.clone(), lease, expected, events);
    Ok(stores.log.append(request).await?.into_result())
}

/// A log is appended to at its head, whole, by the latest lease alone.
async fn check_log(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let run = random_id();
    let events = |nths: &[u64], lease| -> Vec<NewEvent> {
        nths.iter().map(|nth| started(&run, lease, *nth)).collect()
    };
    let whole = || ReadRequest::new(run.clone());
    said.keeps(
        one.log.head(&run).await? == 0 && one.log.read(whole()).await?.is_empty(),
        "log: a run without events has head 0 and reads as none",
    );
    let batch = events(&[1, 2, 3], 1);
    said.keeps(
        append(one, &run, 1, 0, batch.clone()).await? == Ok(3),
        "log: an append answers the log's new head",
    );
    let read = two.log.read(whole()).await?;
    said.keeps(
        read.iter().map(|event| event.seq).eq(1..=3)
            && read
                .iter()
                .map(|event| &event.payload)
                .eq(batch.iter().map(|event| &event.payload)),
        "log: another process reads what was appended, in order, with `seq` from 1",
    );
    said.keeps(
        append(two, &run, 1, 0, batch.clone()).await? == Ok(3) && two.log.head(&run).await? == 3,
        "log: an append sent again is answered as it was, and written once",
    );
    said.keeps(
        append(two, &run, 1, 2, events(&[4], 1)).await? == Err(AppendError::SequenceConflict)
            && append(two, &run, 1, 9, events(&[4], 1)).await?
                == Err(AppendError::SequenceConflict),
        "log: an append that expects another head is a `SequenceConflict`",
    );
    said.keeps(
        append(two, &run, 1, 3, events(&[4, 2], 1)).await? == Err(AppendError::DuplicateEvent)
            && append(two, &run, 1, 3, events(&[4, 4], 1)).await?
                == Err(AppendError::DuplicateEvent),
        "log: an event whose id is taken is a `DuplicateEvent`",
    );
    said.keeps(
        two.log.head(&run).await? == 3,
        "log: an append that is refused writes none of its events",
    );
    let fence = |lease| AppendRequest::fence(run.clone(), lease);
    said.keeps(
        two.log.append(fence(2)).await?.into_result() == Ok(3),
        "log: an append of no events answers the head and needs none",
    );
    said.keeps(
        append(one, &run, 1, 3, events(&[4], 1)).await? == Err(AppendError::LeaseLost)
            && one.log.append(fence(1)).await?.into_result() == Err(AppendError::LeaseLost)
            && one.log.head(&run).await? == 3,
        "log: once a later lease appended, if no events even, an earlier one is `LeaseLost`",
    );
    said.keeps(
        append(one, &run, 1, 0, batch).await? == Ok(3),
        "log: an append sent again is answered as it was, though its lease is lost by now",
    );
    let race = tokio::join!(
        append(one, &run, 2, 3, events(&[5], 2)),
        append(two, &run, 2, 3, events(&[6], 2)),
    );
    let race = [race.0?, race.1?];
    said.keeps(
        race.contains(&Ok(4)) && race.contains(&Err(AppendError::SequenceConflict)),
        "log: of two appends at once one is written, and the other a `SequenceConflict`",
    );

    let seqs = |request| async {
        let read = one.log.read(request).await?;
        PortCall::Ok(read.iter().map(|event| event.seq).collect::<Vec<_>>())
    };
    let from_2 = || whole().from_seq(above_0(2));
    said.keeps(
        seqs(from_2()).await? == [2, 3, 4] && seqs(whole().from_seq(above_0(9))).await?.is_empty(),
        "log: a read starts at its `from_seq`",
    );
    said.keeps(
        seqs(from_2().limit(2)).await? == [2, 3],
        "log: a read answers no more events than its `limit`",
    );
    said.keeps(
        seqs(from_2().max_bytes(above_0(1))).await? == [2],
        "log: a read cut by `max_bytes` still answers its first event",
    );

    one.log.delete(&run).await?;
    one.log.delete(&run).await?;
    said.keeps(
        two.log.head(&run).await? == 0 && two.log.read(whole()).await?.is_empty(),
        "log: nothing is left of a run that is deleted, and deleting it again is no error",
    );
    said.keeps(
        append(two, &run, 1, 0, events(&[1], 1)).await? == Ok(1),
        "log: a log that is deleted begins anew, its highest lease forgotten too",
    );
    one.log.delete(&run).await
}

/// The runs `request` lists, of `ours`, one page after another.
async fn listed(
    stores: &Stores,
    mut request: ListRunsRequest,
    ours: &[&Id],
) -> PortCall<Result<Vec<Id>, &'static str>> {
    request.limit = Some(above_0(2));
    let mut all: Vec<Id> = Vec::new();
    loop {
        let page = stores.log.list_runs(request.clone()).await?;
        if page.run_ids.len() > 2 {
            return Ok(Err(
                "log: a page of `list_runs` holds no more runs than its `limit`",
            ));
        }
        if page.run_ids.is_empty() {
            all.retain(|run| ours.contains(&run));
            return Ok(Ok(all));
        }
        if page.run_ids.iter().any(|run| all.contains(run)) {
            break;
        }
        all.extend(page.run_ids);
        if page.cursor.is_none() {
            break;
        }
        request.cursor = page.cursor;
    }
    Ok(Err(
        "log: a page of `list_runs` with runs has a `cursor`, and the next goes on from there",
    ))
}

/// The runs a log lists.
async fn check_runs(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let (a, b, c) = (random_id(), random_id(), random_id());
    for run in [&a, &b, &c] {
        append(one, run, 1, 0, vec![started(run, 1, 1)]).await?.ok();
    }
    let done = event(
        &a,
        1,
        2,
        "run.completed",
        &json!({ "output": { "ref": "text:done" } }),
    );
    append(one, &a, 1, 1, vec![done]).await?.ok();
    let ours = [&a, &b, &c];
    let labels = serde_json::from_value(json!({ "run": b })).expect("labels");
    let all = ListRunsRequest::default;
    let cases = [
        (
            all(),
            vec![&b, &c, &a],
            "log: `list_runs` answers each run once, the one changed longest ago first",
        ),
        (
            ListRunsRequest {
                newest: true,
                ..all()
            },
            vec![&a, &c, &b],
            "log: `list_runs` asked for the `newest` answers the run changed last first",
        ),
        (
            ListRunsRequest {
                live: true,
                ..all()
            },
            vec![&b, &c],
            "log: `list_runs` asked for `live` ones leaves out a run that has ended",
        ),
        (
            ListRunsRequest {
                labels: Some(labels),
                ..all()
            },
            vec![&b],
            "log: `list_runs` asked for `labels` answers the runs started with them",
        ),
    ];
    for (request, expected, promise) in cases {
        match listed(two, request, &ours).await? {
            Ok(runs) => said.keeps(runs.iter().eq(expected), promise),
            Err(broken) => {
                said.keeps(false, broken);
                break;
            }
        }
    }
    for run in ours {
        one.log.delete(run).await?;
    }
    let left = listed(two, all(), &ours).await?;
    said.keeps(
        left.is_err() || left == Ok(Vec::new()),
        "log: `list_runs` leaves out a run that is deleted",
    );
    Ok(())
}

fn message(id: &str) -> NewInput {
    let data = json!({ "inputId": id, "message": { "content": id } });
    NewInput::new(json!({ "kind": "input.message", "data": data })).expect("an input")
}

/// An input is taken once, and kept until it is acked.
#[allow(
    clippy::too_many_lines,
    reason = "one promise after another, of one queue"
)]
async fn check_inbox(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let run = random_id();
    let clock = one.clock.clone().unwrap_or_else(system_clock);
    let in_ms = |ms: i64| iso_ms(instant_ms(&clock()).unwrap_or_default().saturating_add(ms));
    let push = |id: &'static str, due: Option<IsoTime>| one.inbox.push(&run, message(id), due);
    let request = || PullRequest::new(run.clone(), above_0(100));
    let pull = |request| async {
        let pulled = two.inbox.pull(request).await?;
        let ids = pulled.iter().map(|input| input.input_id().to_string());
        PortCall::Ok(ids.collect::<Vec<_>>())
    };
    let waiting = || two.inbox.waiting(WaitingRequest::only(run.clone()));
    let ack = |id: &str| {
        let id = message(id).input_id().clone();
        two.inbox.ack(AckRequest::new(run.clone(), vec![id]))
    };

    let heard = two.inbox.listen();
    let taken = push("a", None).await?.is_ok();
    said.keeps(taken, "inbox: a run takes inputs before it has a log");
    said.keeps(
        hears(heard).await?,
        "inbox: `listen` ends once an input is pushed, in another process too",
    );
    said.keeps(
        push("a", None).await?.is_ok() && pull(request()).await? == ["a"],
        "inbox: an input pushed again is taken, and queued once",
    );
    push("b", None).await?.ok();
    said.keeps(
        pull(request()).await? == ["a", "b"],
        "inbox: a pull answers the inputs in the order pushed, until they are acked",
    );
    said.keeps(
        two.inbox.pull(request()).await?.first() == Some(&message("a")),
        "inbox: an input is pulled as it was pushed",
    );
    said.keeps(
        pull(PullRequest::new(run.clone(), above_0(1))).await? == ["a"],
        "inbox: a pull answers no more inputs than its `max`",
    );
    said.keeps(
        pull(request().max_bytes(above_0(1))).await? == ["a"],
        "inbox: a pull cut by `max_bytes` still answers its first input",
    );
    let other = PullRequest::new(random_id(), above_0(100));
    said.keeps(
        pull(other).await?.is_empty(),
        "inbox: an input is pulled for its own run alone",
    );
    said.keeps(
        matches!(&waiting().await?[..], [row] if row.run_id == run),
        "inbox: `waiting` answers a run with inputs due once",
    );
    ack("a").await?;
    ack("a").await?;
    said.keeps(
        pull(request()).await? == ["b"],
        "inbox: an input that is acked is not pulled again, and acking it again is no error",
    );
    ack("b").await?;
    said.keeps(
        waiting().await?.is_empty(),
        "inbox: a run whose inputs are all acked is not `waiting`",
    );

    push("later", Some(in_ms(3_600_000))).await?.ok();
    said.keeps(
        pull(request()).await?.is_empty() && waiting().await?.is_empty(),
        "inbox: an input is neither pulled nor its run `waiting` before its `not_before`",
    );
    let heard = two.inbox.listen();
    push("soon", Some(in_ms(200))).await?.ok();
    said.keeps(
        hears(heard).await?,
        "inbox: `listen` ends once an input falls due",
    );
    said.keeps(
        soon(|| pull(request()), |ids| !ids.is_empty()).await? == ["soon"],
        "inbox: an input is pulled once its `not_before` has come",
    );

    one.inbox.delete(&run).await?;
    said.keeps(
        pull(request()).await?.is_empty(),
        "inbox: nothing is left of a queue that is deleted",
    );
    let patience = u64::try_from(PATIENCE.as_millis()).unwrap_or(u64::MAX);
    let (pulled, pushed) = tokio::join!(pull(request().wait_ms(patience)), push("c", None));
    said.keeps(
        pushed?.is_ok(),
        "inbox: a run whose queue was deleted takes inputs again",
    );
    said.keeps(
        pulled? == ["c"],
        "inbox: a pull with `wait_ms` waits for an input, and answers once one is there",
    );
    one.inbox.close(&run).await?;
    one.inbox.close(&run).await?;
    said.keeps(
        pull(request()).await?.is_empty(),
        "inbox: nothing is left of a queue that is closed, and closing it again is no error",
    );
    let refused = two.inbox.push(&run, message("d"), None).await?;
    said.keeps(
        refused.is_err_and(|why| why.code.as_deref() == Some("run-closed")),
        "inbox: a closed run refuses every input as `run-closed`, in another process too",
    );
    Ok(())
}

/// Bytes, under a name of their own.
async fn check_blobs(one: &Stores, two: &Stores, said: &mut Promises) -> PortCall<()> {
    let (Some(one), Some(two)) = (&one.blobs, &two.blobs) else {
        return Ok(());
    };
    let (run, bytes) = (random_id(), b"what a run keeps");
    let mut names = Vec::new();
    for _ in 0..2 {
        match one.put(&run, Some(16), bytes).await {
            Ok(put) => {
                said.keeps(
                    put.size == 16,
                    "blobs: a put answers the size of the content",
                );
                names.push(put.blob);
            }
            Err(PutError::Port(why)) => return Err(why),
            Err(_) => {
                said.keeps(false, "blobs: a put of the size it states is taken");
                return Ok(());
            }
        }
    }
    said.keeps(
        names[0] != names[1],
        "blobs: every put has a name of its own, of the same content too",
    );
    let of = |name: &str, part| {
        let name = name.to_owned();
        let run = &run;
        async move {
            let body = two.get(run, &name, part).await?;
            PortCall::Ok(body.map(|body| (body.size, body.bytes)))
        }
    };
    let whole = Some((16, bytes.to_vec()));
    said.keeps(
        of(&names[0], BlobPart::Content).await? == whole,
        "blobs: another process gets the content that was put",
    );
    let range = ByteRange {
        offset: 5,
        length: 99,
    };
    said.keeps(
        of(&names[0], BlobPart::Range(range)).await? == Some((16, bytes[5..].to_vec())),
        "blobs: a range is cut to the content, and answered with the size of the whole",
    );
    let stored = of(&names[0], BlobPart::Stored).await?;
    said.keeps(
        stored.is_some_and(|(_, stored)| blob_name(&stored) == names[0]),
        "blobs: a blob's name is the hash of its stored form",
    );
    said.keeps(
        two.get(&random_id(), &names[0], BlobPart::Content)
            .await?
            .is_none(),
        "blobs: a blob is the run's it was put for, and no other's",
    );
    let wrong = one.put(&run, Some(17), bytes).await;
    said.keeps(
        matches!(wrong, Err(PutError::Size(_))),
        "blobs: a put of another size than it states is refused as `Size`",
    );
    let only = Deleting::Only(vec![names[0].clone()]);
    one.delete(&run, &only).await?;
    one.delete(&run, &only).await?;
    said.keeps(
        two.stat(&run, &names).await? == [None, Some(16)],
        "blobs: `stat` answers the size of each blob, none for one that is deleted",
    );
    one.delete(&run, &Deleting::Except(vec![names[1].clone()]))
        .await?;
    said.keeps(
        of(&names[1], BlobPart::Content).await? == whole,
        "blobs: a delete of all blobs but some keeps those",
    );
    one.close(&run).await?;
    one.close(&run).await?;
    said.keeps(
        of(&names[1], BlobPart::Content).await?.is_none(),
        "blobs: a run that is closed holds no blobs, and closing it again is no error",
    );
    said.keeps(
        matches!(two.put(&run, None, bytes).await, Err(PutError::Closed(_))),
        "blobs: a run that is closed takes none, in another process too",
    );
    Ok(())
}

/// What a process finds that was not there when it was written.
async fn check_opened_later(one: &Stores, new: &Stores, said: &mut Promises) -> PortCall<()> {
    let run = random_id();
    append(one, &run, 1, 0, vec![started(&run, 1, 1)])
        .await?
        .ok();
    let _ = one.inbox.push(&run, message("a"), None).await?;
    let read = new.log.read(ReadRequest::new(run.clone())).await?;
    let pulled = new
        .inbox
        .pull(PullRequest::new(run.clone(), above_0(1)))
        .await?;
    said.keeps(
        read.len() == 1 && pulled.len() == 1,
        "all: stores opened later hold what those before were given",
    );
    one.log.delete(&run).await?;
    one.inbox.delete(&run).await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use async_trait::async_trait;

    use super::*;
    use crate::event::Event;
    use crate::ports::{AppendResult, LogStore, NodeLog, RunsPage};
    use crate::testing::tokio_clock;

    async fn said_of(open: impl Fn() -> Stores + Send + 'static) -> String {
        let checked = tokio::task::spawn_blocking(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(check_stores(|| async { open() }));
        });
        let panic = checked.await.expect_err("a panic").into_panic();
        *panic.downcast::<String>().expect("text")
    }

    #[tokio::test]
    async fn stores_in_memory_keep_every_promise() {
        let stores = Stores::in_memory();
        check_stores(|| async { stores.clone() }).await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_time_may_be_the_tests_own() {
        let stores = Stores::in_memory_at(&tokio_clock("2026-01-01T00:00:00.000Z"));
        check_stores(|| async { stores.clone() }).await;
        let stores = Stores::in_memory();
        check_stores(|| async { stores.clone() }).await;
    }

    #[tokio::test]
    async fn stores_each_process_has_to_itself_are_told_so() {
        let said = said_of(Stores::in_memory).await;
        for promise in [
            "lease: a run that is held is leased to no other process",
            "log: another process reads what was appended",
            "inbox: `listen` ends once an input is pushed, in another process too",
            "blobs: another process gets the content",
            "all: stores opened later hold",
        ] {
            assert!(said.contains(promise), "{promise}: {said}");
        }
    }

    /// A log that does not look at the lease.
    struct AnyLease(Stores);

    #[async_trait]
    impl LogStore for AnyLease {
        async fn append(&self, mut req: AppendRequest) -> PortCall<AppendResult> {
            req.lease = 9;
            self.0.log.append(req).await
        }
        async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
            self.0.log.read(req).await
        }
    }

    #[async_trait]
    impl NodeLog for AnyLease {
        async fn head(&self, run_id: &Id) -> PortCall<u64> {
            self.0.log.head(run_id).await
        }
        async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
            self.0.log.list_runs(req).await
        }
        async fn delete(&self, run_id: &Id) -> PortCall<()> {
            self.0.log.delete(run_id).await
        }
    }

    #[tokio::test]
    async fn a_store_that_keeps_its_promises_is_not_blamed() {
        let mut stores = Stores::in_memory();
        stores.log = Arc::new(AnyLease(stores.clone()));
        let said = said_of(move || stores.clone()).await;
        assert!(said.contains("an earlier one is `LeaseLost`"), "{said}");
        let of_log = said
            .lines()
            .skip(1)
            .all(|line| line.starts_with("  - log: "));
        assert!(of_log, "{said}");
    }
}
