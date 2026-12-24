//! Each run's queue of inputs, some not due yet.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;
use tokio::sync::Notify;
use tokio::time::Instant;

use super::{index, instant_in, now_ms, until, within_bytes};
use crate::blobs::store::RunClosed;
use crate::event::{Failure, Id, InputId, IsoTime, NewInput};
use crate::json::jcs_bytes;
use crate::ports::{
    AckRequest, Inbox, Listening, NodeInbox, PortCall, PullRequest, Waiting, WaitingRequest,
};
use crate::time::{instant_ms, system_clock, Clock};

struct Queued {
    input: NewInput,
    due: i64,
}

/// A run's inputs in the order they were pushed, and their ids.
#[derive(Default)]
struct Queue {
    inputs: Vec<Queued>,
    ids: HashSet<InputId>,
}

impl Queue {
    /// When its earliest input is due.
    fn first_due(&self) -> Option<i64> {
        self.inputs.iter().map(|queued| queued.due).min()
    }
}

#[derive(Default)]
struct Queues {
    runs: HashMap<Id, Queue>,
    closed: HashSet<Id>,
}

/// Each run's queue of inputs, in memory. The runs it closed stay closed for
/// as long as it lives.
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

impl fmt::Debug for MemoryInbox {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The inputs are what users said.
        f.debug_struct("MemoryInbox").finish_non_exhaustive()
    }
}

impl MemoryInbox {
    /// An empty inbox whose inputs fall due by `clock`.
    pub fn new(clock: Clock) -> Self {
        Self {
            queues: Mutex::default(),
            pushed: Notify::new(),
            shut: Notify::new(),
            clock,
        }
    }

    fn queues(&self) -> MutexGuard<'_, Queues> {
        self.queues.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The inputs asked for that are due, or when the next one is, when none
    /// is and the run may still get one.
    fn due(&self, req: &PullRequest) -> Result<Vec<NewInput>, Option<Instant>> {
        let now = now_ms(&self.clock);
        let queues = self.queues();
        let queue = queues.runs.get(&req.run_id);
        let inputs = queue.map_or(&[][..], |queue| &queue.inputs);
        let due = inputs.iter().filter(|queued| queued.due <= now);
        let due = due.take(index(req.max.get())).map(|queued| &queued.input);
        let size = |input: &&NewInput| jcs_bytes(input.as_value());
        let due: Vec<_> = within_bytes(due, req.max_bytes, size).cloned().collect();
        if !due.is_empty() || queues.closed.contains(&req.run_id) {
            return Ok(due);
        }
        let next = queue.and_then(Queue::first_due);
        Err(next.and_then(|due| instant_in(due.saturating_sub(now).unsigned_abs())))
    }

    /// When the next input due after `since` falls due.
    fn next_due(&self, since: i64) -> Option<Instant> {
        let queues = self.queues();
        let dues = queues.runs.values().flat_map(|queue| &queue.inputs);
        let next = dues
            .map(|queued| queued.due)
            .filter(|due| *due > since)
            .min()?;
        instant_in(next.saturating_sub(since).unsigned_abs())
    }
}

#[async_trait]
impl Inbox for MemoryInbox {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        let deadline = instant_in(req.wait_ms.unwrap_or(0));
        loop {
            let (pushed, shut) = (self.pushed.notified(), self.shut.notified());
            let next = match self.due(&req) {
                Ok(due) => return Ok(due),
                Err(next) => next,
            };
            if deadline.is_some_and(|deadline| deadline <= Instant::now()) {
                return Ok(Vec::new());
            }
            tokio::select! {
                () = pushed => {}
                () = shut => {}
                () = until(next) => {}
                () = until(deadline) => {}
            }
        }
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        let mut queues = self.queues();
        if let Some(queue) = queues.runs.get_mut(&req.run_id) {
            for id in &req.input_ids {
                queue.ids.remove(id);
            }
            let Queue { inputs, ids } = queue;
            inputs.retain(|queued| ids.contains(queued.input.input_id()));
            if inputs.is_empty() {
                queues.runs.remove(&req.run_id);
            }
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
    ) -> PortCall<Result<(), Failure>> {
        let due = not_before.as_ref().map_or_else(
            || now_ms(&self.clock),
            |at| instant_ms(at).unwrap_or(i64::MAX),
        );
        let mut queues = self.queues();
        if queues.closed.contains(run_id) {
            return Ok(Err(RunClosed(run_id.to_string()).failure()));
        }
        let queue = queues.runs.entry(run_id.clone()).or_default();
        if queue.ids.insert(input.input_id().clone()) {
            queue.inputs.push(Queued { input, due });
            self.pushed.notify_waiters();
        }
        Ok(Ok(()))
    }

    async fn waiting(&self, req: WaitingRequest) -> PortCall<Vec<Waiting>> {
        let now = now_ms(&self.clock);
        let queues = self.queues();
        let waits = |(run_id, queue): (&Id, &Queue)| {
            let first = queue.first_due().filter(|due| *due <= now)?;
            Some(Waiting {
                run_id: run_id.clone(),
                waited_ms: now.saturating_sub(first),
            })
        };
        let mut waiting: Vec<Waiting> = match &req.run_id {
            Some(only) => {
                let run = queues.runs.get_key_value(only);
                run.and_then(waits).into_iter().collect()
            }
            None => queues.runs.iter().filter_map(waits).collect(),
        };
        waiting.sort_by_key(|run| std::cmp::Reverse(run.waited_ms));
        waiting.truncate(index(req.limit.get()));
        Ok(waiting)
    }

    fn listen(&self) -> Listening<'_> {
        // Told of a push from here on, polled or not.
        let pushed = self.pushed.notified();
        let next = self.next_due(now_ms(&self.clock));
        Box::pin(async move {
            tokio::select! {
                () = pushed => {}
                () = until(next) => {}
            }
            Ok(())
        })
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

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;
    use std::time::Duration;

    use serde_json::json;
    use tokio::time::timeout;

    use super::*;
    use crate::time::iso_ms;

    const SOON: Duration = Duration::from_secs(1);

    fn run() -> Id {
        Id::new("run-1").unwrap()
    }

    fn signal(id: &str) -> NewInput {
        let data = json!({ "inputId": id, "name": "go", "payload": 1 });
        NewInput::new(json!({ "kind": "input.signal", "data": data })).unwrap()
    }

    fn pull(max: u64) -> PullRequest {
        PullRequest::new(run(), NonZeroU64::new(max).unwrap())
    }

    /// A clock that moves with the runtime's.
    fn clock() -> Clock {
        let start = Instant::now();
        std::sync::Arc::new(move || iso_ms(i64::try_from(start.elapsed().as_millis()).unwrap()))
    }

    #[tokio::test(start_paused = true)]
    async fn a_pull_waits_as_long_as_it_was_told_and_no_longer() {
        let inbox = MemoryInbox::default();
        let start = Instant::now();
        let pulled = inbox.pull(pull(1).wait_ms(30_000)).await.unwrap();
        assert!(pulled.is_empty());
        assert_eq!(start.elapsed(), Duration::from_secs(30));
    }

    #[tokio::test(start_paused = true)]
    async fn a_pull_waits_without_end_when_told_the_longest_wait() {
        let inbox = MemoryInbox::new(clock());
        let later = Some(iso_ms(5_000));
        inbox
            .push(&run(), signal("a"), later)
            .await
            .unwrap()
            .unwrap();
        let start = Instant::now();
        let pulled = inbox.pull(pull(1).wait_ms(u64::MAX)).await.unwrap();
        assert_eq!(pulled.len(), 1);
        assert_eq!(start.elapsed(), Duration::from_secs(5));
    }

    #[tokio::test(start_paused = true)]
    async fn a_listener_hears_of_what_came_before_it_was_polled() {
        let inbox = MemoryInbox::new(clock());
        let listening = inbox.listen();
        inbox
            .push(&run(), signal("a"), None)
            .await
            .unwrap()
            .unwrap();
        timeout(SOON, listening).await.unwrap().unwrap();

        let later = Some(iso_ms(500));
        inbox
            .push(&run(), signal("b"), later)
            .await
            .unwrap()
            .unwrap();
        let listening = inbox.listen();
        tokio::time::advance(Duration::from_millis(700)).await;
        timeout(Duration::from_millis(1), listening)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn a_run_whose_inputs_are_all_acked_takes_no_room() {
        let inbox = MemoryInbox::default();
        inbox
            .push(&run(), signal("a"), None)
            .await
            .unwrap()
            .unwrap();
        let acked = AckRequest::new(run(), vec![InputId::new("a").unwrap()]);
        inbox.ack(acked).await.unwrap();
        assert!(inbox.queues().runs.is_empty());
    }

    #[tokio::test]
    async fn a_pull_keeps_to_its_count_and_its_bytes() {
        let inbox = MemoryInbox::default();
        for id in ["a", "b", "c", "a"] {
            inbox.push(&run(), signal(id), None).await.unwrap().unwrap();
        }
        let ids = |inputs: Vec<NewInput>| -> Vec<String> {
            let ids = inputs.iter().map(|input| input.input_id().to_string());
            ids.collect()
        };
        assert_eq!(ids(inbox.pull(pull(2)).await.unwrap()), ["a", "b"]);
        let one = jcs_bytes(signal("a").as_value()) as u64;
        for (bytes, count) in [(1, 1), (one, 1), (2 * one, 2), (9 * one, 3)] {
            let bounded = pull(9).max_bytes(NonZeroU64::new(bytes).unwrap());
            assert_eq!(inbox.pull(bounded).await.unwrap().len(), count);
        }
        let acked = AckRequest::new(run(), vec![InputId::new("b").unwrap()]);
        inbox.ack(acked).await.unwrap();
        assert_eq!(ids(inbox.pull(pull(9)).await.unwrap()), ["a", "c"]);
    }
}
