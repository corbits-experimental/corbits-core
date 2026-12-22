//! The node's stores as a conversation breaks them: a call of its choice
//! fails, or waits until it is let go.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::watch;

use crate::blobs::store::{
    BlobBody, BlobStore, ByteRange, Deleting, MemoryBlobs, PutError, PutResult, RunClosed,
};
use crate::event::{Event, Id, IsoTime, NewInput};
use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use crate::ports::{
    Abandoned, AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Holder,
    Inbox, Lease, LogStore, NodeInbox, NodeLease, NodeLog, PortCall, PortError, PullRequest,
    ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest, RenewResult, RunsPage, Waiting,
};
use crate::wire_shapes::{ListRunsRequest, WaitingRequest};

const FAILED: &str = "the conversation failed ";

/// Whether an error is a failure a conversation asked for.
pub(super) fn is_fault(error: &PortError) -> bool {
    error.0.starts_with(FAILED)
}

struct Hold {
    reached: watch::Sender<bool>,
    go: watch::Sender<bool>,
}

enum Armed {
    Fail,
    Hold(Arc<Hold>),
}

#[derive(Default)]
struct Book {
    counts: HashMap<String, u64>,
    armed: HashMap<(String, u64), Armed>,
    holds: HashMap<String, Arc<Hold>>,
    made: Vec<String>,
}

#[derive(Default)]
pub(super) struct Faults(Mutex<Book>);

impl Faults {
    fn book(&self) -> MutexGuard<'_, Book> {
        self.0.lock().expect("never poisoned")
    }

    pub fn fail(&self, call: &str, nth: u64) {
        self.book().armed.insert((call.into(), nth), Armed::Fail);
    }

    pub fn hold(&self, call: &str, nth: u64) {
        let hold = Arc::new(Hold {
            reached: watch::channel(false).0,
            go: watch::channel(false).0,
        });
        let mut book = self.book();
        book.holds.insert(call.into(), hold.clone());
        book.armed.insert((call.into(), nth), Armed::Hold(hold));
    }

    /// Returns once the held call is made; false when none is held.
    pub async fn reached(&self, call: &str) -> bool {
        let hold = self.book().holds.get(call).cloned();
        let Some(hold) = hold else { return false };
        let mut reached = hold.reached.subscribe();
        let made = reached.wait_for(|reached| *reached).await;
        made.is_ok()
    }

    pub fn go(&self, call: &str) -> bool {
        let hold = self.book().holds.remove(call);
        hold.is_some_and(|hold| {
            hold.go.send_replace(true);
            true
        })
    }

    pub fn let_all_go(&self) {
        for (_, hold) in self.book().holds.drain() {
            hold.go.send_replace(true);
        }
    }

    /// The calls the node made since it was last asked.
    pub fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.book().made)
    }

    /// Counts a call, and answers what holds it.
    fn made(&self, call: &str) -> PortCall<Option<Arc<Hold>>> {
        let mut book = self.book();
        let count = book.counts.entry(call.into()).or_default();
        *count += 1;
        let nth = *count;
        book.made.push(call.into());
        let hold = match book.armed.get(&(call.to_string(), nth)) {
            None => return Ok(None),
            Some(Armed::Fail) => return Err(PortError(format!("{FAILED}{call}"))),
            Some(Armed::Hold(hold)) => hold.clone(),
        };
        hold.reached.send_replace(true);
        Ok(Some(hold))
    }

    async fn pass(&self, call: &str) -> PortCall<()> {
        if let Some(hold) = self.made(call)? {
            let mut go = hold.go.subscribe();
            let _ = go.wait_for(|go| *go).await;
        }
        Ok(())
    }

    /// `pass` for a port that is not async: it holds the thread.
    fn pass_blocking(&self, call: &str) -> PortCall<()> {
        if let Some(hold) = self.made(call)? {
            while !*hold.go.borrow() {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        Ok(())
    }
}

/// A store as the node reaches it.
pub(super) struct Faulty<S> {
    pub store: Arc<S>,
    pub faults: Arc<Faults>,
}

#[async_trait]
impl LogStore for Faulty<MemoryLogStore> {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.faults.pass("log-store.append").await?;
        self.store.append(req).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.faults.pass("log-store.read").await?;
        self.store.read(req).await
    }
}

#[async_trait]
impl NodeLog for Faulty<MemoryLogStore> {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        self.faults.pass("log-store.head").await?;
        self.store.head(run_id).await
    }

    async fn list_runs(&self, req: ListRunsRequest) -> PortCall<RunsPage> {
        self.faults.pass("log-store.list-runs").await?;
        self.store.list_runs(req).await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.faults.pass("log-store.delete").await?;
        self.store.delete(run_id).await
    }
}

#[async_trait]
impl Lease for Faulty<MemoryLease> {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.faults.pass("lease.acquire").await?;
        self.store.acquire(req).await
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.faults.pass("lease.renew").await?;
        self.store.renew(req).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        self.faults.pass("lease.release").await?;
        self.store.release(req).await
    }
}

#[async_trait]
impl NodeLease for Faulty<MemoryLease> {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        self.faults.pass("lease.abandoned").await?;
        self.store.abandoned(req).await
    }

    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        self.faults.pass("lease.holder").await?;
        self.store.holder(run_id).await
    }

    async fn listen(&self) -> PortCall<()> {
        self.faults.pass("lease.listen").await?;
        self.store.listen().await
    }
}

#[async_trait]
impl Inbox for Faulty<MemoryInbox> {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.faults.pass("inbox.pull").await?;
        self.store.pull(req).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.faults.pass("inbox.ack").await?;
        self.store.ack(req).await
    }
}

#[async_trait]
impl NodeInbox for Faulty<MemoryInbox> {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), RunClosed>> {
        self.faults.pass("inbox.push").await?;
        self.store.push(run_id, input, not_before).await
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        self.faults.pass("inbox.waiting").await?;
        self.store.waiting(req).await
    }

    async fn listen(&self) -> PortCall<()> {
        self.faults.pass("inbox.listen").await?;
        self.store.listen().await
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.faults.pass("inbox.delete").await?;
        self.store.delete(run_id).await
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        self.faults.pass("inbox.close").await?;
        self.store.close(run_id).await
    }
}

/// The calls of the blobs whose answer has no room for a failure, which a
/// conversation can hold but not fail.
pub(super) const UNFAILING: [&str; 3] = ["blobs.put", "blobs.get", "blobs.stat"];

impl BlobStore for Faulty<MemoryBlobs> {
    fn put(&self, run_id: &str, size: Option<u64>, bytes: &[u8]) -> Result<PutResult, PutError> {
        let _ = self.faults.pass_blocking("blobs.put");
        self.store.put(run_id, size, bytes)
    }

    fn get(
        &self,
        run_id: &str,
        blob: &str,
        range: Option<ByteRange>,
        stored: bool,
    ) -> Option<BlobBody> {
        let _ = self.faults.pass_blocking("blobs.get");
        self.store.get(run_id, blob, range, stored)
    }

    fn stat(&self, run_id: &str, blob: &str) -> Option<u64> {
        let _ = self.faults.pass_blocking("blobs.stat");
        self.store.stat(run_id, blob)
    }

    fn delete(&self, run_id: &str, what: &Deleting) -> PortCall<()> {
        self.faults.pass_blocking("blobs.delete")?;
        self.store.delete(run_id, what)
    }

    fn close(&self, run_id: &str) -> PortCall<()> {
        self.faults.pass_blocking("blobs.close")?;
        self.store.close(run_id)
    }
}
