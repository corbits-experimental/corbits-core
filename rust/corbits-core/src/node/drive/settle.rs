//! Ending a run whose work no executor took in time (§3.1).

use std::collections::HashSet;
use std::num::NonZeroU64;

use serde::Serialize;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::lease::{Held, Left};
use super::{asked, events_of, Node, NodeError};
use crate::blobs::entries;
use crate::blobs::store::Deleting;
use crate::child::is_unrecorded;
use crate::event::{Id, InputId, NewEvent, NewInput};
use crate::json::to_json;
use crate::node::unserved::{
    refused_spills, unserved_due_in_ms, unserved_verdict, Seen, UnservedVerdict, Waited,
};
use crate::ports::{Abandoned, AppendResult, WaitingRequest};
use crate::state::RunState;

/// What a look at a run found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    /// Whether this look closed the run's work: it wrote the run's end, or
    /// refused what was still queued for a run that had ended.
    pub ended: bool,
    /// In how many milliseconds to look again, `None` when no look is due
    /// until the run's log, inbox or lease changes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_in_ms: Option<i64>,
}

impl Look {
    fn again(due_in_ms: Option<i64>) -> Self {
        Self {
            ended: false,
            due_in_ms,
        }
    }
}

const PULL_MAX: NonZeroU64 = NonZeroU64::new(1_000).unwrap();

/// One run, asked for alone.
fn only(run_id: &Id) -> WaitingRequest {
    WaitingRequest {
        limit: NonZeroU64::MIN,
        run_id: Some(run_id.clone()),
    }
}

fn abandoned_for(abandoned: &Abandoned) -> Waited {
    Waited {
        waited_ms: abandoned.waited_ms,
    }
}

/// Whether the run has work an executor is still to take.
fn working(state: &RunState, inputs: &[NewInput]) -> bool {
    let pending = || inputs.iter().any(|input| !is_unrecorded(state, input));
    !state.is_terminal() && (state.head == 1 || !state.in_flight.is_empty() || pending())
}

impl Node {
    /// Ends a run whose work no executor took in time: recorded as
    /// cancelled when a cancel was queued for it, and failed otherwise. The
    /// bound is the run's `scheduleToStartMs`, or the node's for a run that
    /// has none. The duties the end owes are served before the lease goes
    /// back, so a parent hears of a child ended so.
    ///
    /// Call it for the runs the inbox and the lease list as waiting, and
    /// again when the look says.
    ///
    /// # Errors
    ///
    /// When a store does not answer. The run may have been ended, and its
    /// lease goes back unfinished, so it is listed as abandoned. Another look
    /// does not serve what its end owes:
    /// [`serve_duties`](Self::serve_duties) does.
    pub async fn settle(&self, run_id: &Id, stop: &CancellationToken) -> Result<Look, NodeError> {
        let state = self.shared_state(run_id, stop).await?;
        if state.status.run_id.is_none() {
            return Ok(Look::default());
        }
        let abandoned = asked(stop, self.lease.abandoned(only(run_id))).await?.pop();
        let mut seen = Seen {
            abandoned: abandoned.as_ref().map(abandoned_for),
            waiting: self.waiting(run_id, stop).await?,
            ..Seen::default()
        };
        if state.status.schedule_to_start_ms.is_none() {
            if seen.waiting.is_none() {
                return Ok(Look::default());
            }
            seen.inputs = Some(self.queued(run_id, PULL_MAX, stop).await?);
        }
        let due = unserved_due_in_ms(&state, &seen);
        if due.is_none_or(|due| due > 0) {
            return Ok(Look::again(due));
        }
        let Ok(mut held) = self.acquire(run_id, self.lease_ttl_ms, stop).await? else {
            return Ok(Look::default());
        };
        // Unless it is known to have no work left.
        held.left = Left::Unfinished;
        let look = self
            .settle_held(run_id, &mut held, abandoned.as_ref(), stop)
            .await;
        held.release(stop).await;
        look
    }

    async fn waiting(
        &self,
        run_id: &Id,
        stop: &CancellationToken,
    ) -> Result<Option<Waited>, NodeError> {
        let waiting = asked(stop, self.inbox.waiting(only(run_id))).await?.pop();
        Ok(waiting.map(|run| Waited {
            waited_ms: run.waited_ms,
        }))
    }

    /// Judged again under the lease: an executor may have led the run
    /// between the look and the lease.
    async fn settle_held(
        &self,
        run_id: &Id,
        held: &mut Held,
        abandoned: Option<&Abandoned>,
        stop: &CancellationToken,
    ) -> Result<Look, NodeError> {
        let state = self.shared_state(run_id, stop).await?;
        let inputs = self.queued(run_id, PULL_MAX, stop).await?;
        let left: Vec<InputId> = (inputs.iter())
            .filter(|input| is_unrecorded(&state, input))
            .map(|input| input.input_id().clone())
            .collect();
        if !left.is_empty() {
            self.ack(run_id, left, stop).await?;
        }
        // Another lease since the look means someone took the run up.
        let kept = abandoned.filter(|run| held.number == run.lease + 1);
        let seen = Seen {
            held: false,
            abandoned: kept.map(abandoned_for),
            waiting: self.waiting(run_id, stop).await?,
            inputs: Some(inputs.clone()),
        };
        let verdict = unserved_verdict(&state, &seen);
        if verdict.append.is_empty() {
            if !working(&state, &inputs) {
                held.left = Left::Finished;
            }
            return Ok(Look::again(unserved_due_in_ms(&state, &seen)));
        }
        let events = self.ending(&state, run_id, held.number, &verdict)?;
        let appended = self
            .append(run_id, Some(state.head), held.number, events, stop)
            .await?;
        if let AppendResult::Err(_) = appended {
            return Ok(Look::default());
        }
        self.ack(run_id, verdict.ack.clone(), stop).await?;
        self.unput(run_id, refused_spills(&verdict, &inputs), stop)
            .await?;
        self.serve_duties(run_id, None, stop).await?;
        held.left = Left::Finished;
        Ok(Look {
            ended: true,
            due_in_ms: None,
        })
    }

    /// The verdict's events: the run's end caused by the cancel recorded
    /// with it, or else by its start.
    fn ending(
        &self,
        state: &RunState,
        run_id: &Id,
        held: u64,
        verdict: &UnservedVerdict,
    ) -> Result<Vec<NewEvent>, NodeError> {
        let mut cause = state.status.started_id.clone();
        let stamp = |draft: &Value| {
            let id = (self.ids)();
            let kind = draft["kind"].as_str().unwrap_or_default();
            let ends = matches!(kind, "run.cancelled" | "run.failed");
            let event = self.stamped(run_id, held, draft, &id, cause.as_ref().filter(|_| ends));
            if kind == "input.cancel" {
                cause = Some(id);
            }
            event
        };
        events_of(verdict.append.iter().map(stamp))
    }

    /// Deletes the blobs of inputs refused, but one some event names.
    async fn unput(
        &self,
        run_id: &Id,
        spilled: Vec<String>,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let Some(blobs) = self.blob_store().filter(|_| !spilled.is_empty()) else {
            return Ok(());
        };
        let log = self.read(run_id, None, stop).await?;
        let named = log.iter().flat_map(|event| entries(&to_json(event)));
        let named: HashSet<String> = named.map(|entry| entry.blob.to_string()).collect();
        let ids: Vec<String> = spilled
            .into_iter()
            .filter(|blob| !named.contains(blob))
            .collect();
        if !ids.is_empty() {
            asked(stop, blobs.delete(run_id, &Deleting::Only(ids))).await?;
        }
        Ok(())
    }
}
