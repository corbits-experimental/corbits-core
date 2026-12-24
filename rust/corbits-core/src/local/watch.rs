//! How a runtime hears of work: what its stores say waits, now and as it
//! comes, and what an earlier process left.

use std::collections::HashSet;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

use super::drive::{Backoff, Because, Cancel, Inner, CANCEL_GAP, TOLD_AFTER};
use super::RuntimeError;
use crate::event::Id;
use crate::parked;
use crate::ports::{ListRunsRequest, WaitingRequest};
use crate::readers::children_to_look_up;
use crate::state::{RunState, RunStatus};

/// The most runs asked for at once that something waits for, beside those
/// parked.
const MOST_WAITING: NonZeroU64 = NonZeroU64::new(10_000).unwrap();
/// The least time from one look for work to the next.
const GAP: Duration = Duration::from_millis(5);
/// How many runs' troubles are remembered before those over are dropped.
const MOST_TROUBLES: usize = 10_000;
const PAGE: NonZeroU64 = NonZeroU64::new(100).unwrap();

/// Whether a run at rest has, or may be owed, something that no store says
/// waits: a call cut short, a timer never queued, a child never started.
fn may_be_owed(state: &RunState) -> bool {
    state.head == 1
        || !state.in_flight.is_empty()
        || !state.messages.is_empty()
        || state.timers.iter().any(|timer| !timer.fired)
        || !children_to_look_up(state).is_empty()
        || state.parent_run_id().is_some()
}

impl Inner {
    /// Goes on with every run an input came for or whose holder left it
    /// unfinished, until the runtime goes.
    pub(super) async fn watch(self: Arc<Self>) {
        // Whoever waits for a run is told when nothing drives runs any more:
        // the tokio runtime went.
        let _over = self.closing.clone().drop_guard();
        let mut backoff = Backoff::new();
        let mut failures: u32 = 0;
        while !self.closing.is_cancelled() {
            let begun = Instant::now();
            // A task of its own: a store that panics fails this look alone.
            match tokio::spawn(self.clone().hear()).await {
                Ok(Ok(())) => {
                    backoff = Backoff::new();
                    failures = 0;
                    // A store may say something came when nothing did.
                    self.rest(GAP.saturating_sub(begun.elapsed())).await;
                }
                failed => {
                    failures = failures.saturating_add(1);
                    if failures == TOLD_AFTER {
                        let why = match failed {
                            Ok(Err(why)) => why,
                            _ => RuntimeError::Store("a store panicked".into()),
                        };
                        self.tell(None, &why);
                    }
                    self.rest(backoff.next()).await;
                }
            }
        }
    }

    /// Looks for work, and returns once there may be more.
    async fn hear(self: Arc<Self>) -> Result<(), RuntimeError> {
        // Listened before looked, so nothing falls between the two.
        let inbox = self.stores.inbox.listen();
        let lease = self.stores.lease.listen();
        let heard = async {
            let again = self.look().await?;
            tokio::select! {
                heard = inbox => heard?,
                heard = lease => heard?,
                () = tokio::time::sleep(CANCEL_GAP), if again => {}
            }
            Ok(())
        };
        tokio::select! {
            () = self.closing.cancelled() => Ok(()),
            heard = heard => heard,
        }
    }

    /// Whether to look again soon, though nothing may come meanwhile.
    async fn look(self: &Arc<Self>) -> Result<bool, RuntimeError> {
        // The parked ones stay listed, and keep no other out.
        let troubled = self.troubled();
        let limit = MOST_WAITING.saturating_add(troubled as u64);
        let waiting = self.stores.inbox.waiting(WaitingRequest::new(limit));
        let waiting = waiting.await?.into_iter().map(|run| run.run_id);
        let mut listed = HashSet::new();
        let mut again = false;
        for run_id in waiting {
            match self.looks_for_cancel(&run_id) {
                Cancel::NoMatter => self.go_on(&run_id, Because::Input),
                Cancel::Now => {
                    let unheard = self.node.unheard(&run_id, &self.stop).await?;
                    if unheard.iter().any(|kind| kind == "input.cancel") {
                        self.retry(&run_id);
                    }
                }
                Cancel::Later => again = true,
            }
            listed.insert(run_id);
        }
        let left = self.stores.lease.abandoned(WaitingRequest::new(limit));
        for run in left.await? {
            self.go_on(&run.run_id, Because::Left);
            listed.insert(run.run_id);
        }
        if troubled > MOST_TROUBLES {
            self.keep_troubles(|run_id| listed.contains(run_id));
        }
        Ok(again)
    }

    /// Goes on with the unfinished runs of the stores, each looked at once:
    /// a process may have gone before it queued a timer, and stores may have
    /// lost all but the logs.
    pub(super) async fn take_up_unfinished(self: Arc<Self>) {
        let mut backoff = Backoff::new();
        while !self.closing.is_cancelled() {
            // As a look of the watch.
            match tokio::spawn(self.clone().sweep()).await {
                Ok(()) => return,
                Err(_) => self.rest(backoff.next()).await,
            }
        }
    }

    async fn sweep(self: Arc<Self>) {
        let mut backoff = Backoff::new();
        // The newest first: a run that changes meanwhile is not met again.
        let mut asked = ListRunsRequest {
            limit: Some(PAGE),
            live: true,
            newest: true,
            ..ListRunsRequest::default()
        };
        while !self.closing.is_cancelled() {
            let page = tokio::select! {
                () = self.closing.cancelled() => return,
                page = self.stores.log.list_runs(asked.clone()) => page,
            };
            let Ok(page) = page else {
                self.rest(backoff.next()).await;
                continue;
            };
            backoff = Backoff::new();
            for run_id in &page.run_ids {
                match self.node.state(run_id, &self.stop).await {
                    Ok(state) => self.take_up(run_id, &state),
                    // Driving it meets the same trouble, and tells of it.
                    Err(_) => self.go_on(run_id, Because::Owed),
                }
            }
            if page.run_ids.is_empty() || page.cursor.is_none() {
                break;
            }
            asked.cursor = page.cursor;
        }
        self.taken_up.cancel();
    }

    /// Goes on with a run as its log says it stands. One that only waits for
    /// its caller is left at rest, if its director is held.
    pub(super) fn take_up(self: &Arc<Self>, run_id: &Id, state: &RunState) {
        let status = &state.status;
        if status.director_ref.is_none() || status.status != RunStatus::Running {
            return;
        }
        if may_be_owed(state) || parked::resolve(&*self.held, run_id, state).is_none() {
            self.go_on(run_id, Because::Owed);
        }
    }
}
