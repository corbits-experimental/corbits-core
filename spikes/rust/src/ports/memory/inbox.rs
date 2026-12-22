//! Each run's queue of inputs, some not due yet.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::sync::Notify;

use super::{index, now_ms, until_due};
use crate::blobs::store::RunClosed;
use crate::event::{Id, IsoTime, NewInput};
use crate::json::jcs_bytes;
use crate::ports::{AckRequest, Inbox, NodeInbox, PortCall, PullRequest, Waiting};
use crate::time::{instant_ms, system_clock, Clock};
use crate::wire_shapes::WaitingRequest;

struct Queued {
    input: NewInput,
    due: i64,
}

#[derive(Default)]
struct Queues {
    runs: HashMap<Id, Vec<Queued>>,
    closed: HashSet<Id>,
}

pub struct MemoryInbox {
    queues: Mutex<Queues>,
    pushed: Notify,
    shut: Notify,
    clock: Clock,
}

impl Default for MemoryInbox {
    fn default() -> Self {
        Self::new(system_clock())
    }
}

impl MemoryInbox {
    pub fn new(clock: Clock) -> Self {
        Self {
            queues: Mutex::default(),
            pushed: Notify::new(),
            shut: Notify::new(),
            clock,
        }
    }

    fn queues(&self) -> MutexGuard<'_, Queues> {
        self.queues.lock().expect("the inbox is never poisoned")
    }

    /// Queues `input` once per input id, due at `not_before` or now.
    pub fn queue(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<&IsoTime>,
    ) -> Result<(), RunClosed> {
        let due = not_before.map_or_else(|| now_ms(&self.clock), instant_ms);
        let mut queues = self.queues();
        if queues.closed.contains(run_id) {
            return Err(RunClosed(run_id.to_string()));
        }
        let queue = queues.runs.entry(run_id.clone()).or_default();
        let id = input.input_id();
        if !queue.iter().any(|queued| queued.input.input_id() == id) {
            queue.push(Queued { input, due });
            self.pushed.notify_waiters();
        }
        Ok(())
    }

    /// The inputs due, or how long until one is, when none is and the run
    /// may still get one.
    fn due(&self, run_id: &Id) -> Result<Vec<NewInput>, Option<i64>> {
        let now = now_ms(&self.clock);
        let queues = self.queues();
        let queue = queues.runs.get(run_id).map(Vec::as_slice);
        let queue = queue.unwrap_or_default();
        let due = queue.iter().filter(|queued| queued.due <= now);
        let due: Vec<NewInput> = due.map(|queued| queued.input.clone()).collect();
        if !due.is_empty() || queues.closed.contains(run_id) {
            return Ok(due);
        }
        Err(queue.iter().map(|queued| queued.due - now).min())
    }

    /// Pulls what is due, `max_bytes` the room for its JCS together, and
    /// never none when there is some.
    pub async fn take(&self, req: &PullRequest, max_bytes: Option<u64>) -> Vec<NewInput> {
        let wait = Duration::from_millis(req.wait_ms.unwrap_or(0));
        let since = Instant::now();
        let inputs = loop {
            let (pushed, shut) = (self.pushed.notified(), self.shut.notified());
            let next = match self.due(&req.run_id) {
                Ok(due) => break due,
                Err(next) => next,
            };
            let left = wait.saturating_sub(since.elapsed());
            if left.is_zero() {
                break Vec::new();
            }
            tokio::select! {
                () = pushed => {}
                () = shut => {}
                () = until_due(next) => {}
                () = tokio::time::sleep(left) => {}
            }
        };
        let mut left = max_bytes;
        let mut taken = Vec::new();
        for input in inputs.into_iter().take(index(req.max)) {
            if let Some(room) = &mut left {
                let bytes = jcs_bytes(input.as_value()) as u64;
                if bytes > *room && !taken.is_empty() {
                    break;
                }
                *room = room.saturating_sub(bytes);
            }
            taken.push(input);
        }
        taken
    }

    /// When the next input not due yet falls due.
    fn next_due(&self) -> Option<i64> {
        let now = now_ms(&self.clock);
        let queues = self.queues();
        let waits = queues
            .runs
            .values()
            .flatten()
            .map(|queued| queued.due - now);
        waits.filter(|ms| *ms > 0).min()
    }
}

#[async_trait]
impl Inbox for MemoryInbox {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        Ok(self.take(&req, None).await)
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        let mut queues = self.queues();
        if let Some(queue) = queues.runs.get_mut(&req.run_id) {
            queue.retain(|queued| !req.input_ids.contains(queued.input.input_id()));
        }
        Ok(())
    }
}

#[async_trait]
impl NodeInbox for MemoryInbox {
    async fn push(
        &self,
        run_id: &Id,
        input: NewInput,
        not_before: Option<IsoTime>,
    ) -> PortCall<Result<(), RunClosed>> {
        Ok(self.queue(run_id, input, not_before.as_ref()))
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        let now = now_ms(&self.clock);
        let queues = self.queues();
        let asked = |run_id: &Id| req.run_id.as_ref().is_none_or(|only| only == run_id);
        let mut waiting: Vec<Waiting> = (queues.runs.iter())
            .filter(|(run_id, _)| asked(run_id))
            .filter_map(|(run_id, queue)| {
                let first = queue.iter().map(|queued| queued.due).min()?;
                (first <= now).then(|| Waiting {
                    run_id: run_id.clone(),
                    waited_ms: now - first,
                })
            })
            .collect();
        waiting.sort_by_key(|run| std::cmp::Reverse(run.waited_ms));
        waiting.truncate(index(req.limit.get()));
        Ok(waiting)
    }

    async fn listen(&self) -> PortCall<()> {
        let pushed = self.pushed.notified();
        tokio::select! {
            () = pushed => {}
            () = until_due(self.next_due()) => {}
        }
        Ok(())
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.queues().runs.remove(run_id);
        Ok(())
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        let mut queues = self.queues();
        queues.runs.remove(run_id);
        queues.closed.insert(run_id.clone());
        self.shut.notify_waiters();
        Ok(())
    }
}
