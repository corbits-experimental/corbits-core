//! Ending a run whose work no executor took in time (§3.1).

use std::collections::HashSet;
use std::num::NonZeroU64;

use serde::Serialize;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{asked, Done, Node};
use crate::blobs::entries;
use crate::blobs::store::Deleting;
use crate::child::is_unrecorded;
use crate::event::{Id, NewInput};
use crate::json::to_json;
use crate::node::unserved::{
    refused_spills, unserved_due_in_ms, unserved_verdict, Seen, UnservedVerdict, Waited,
};
use crate::node::LeaseAnswer;
use crate::ports::{Abandoned, AckRequest, AppendResult, PullRequest};
use crate::state::RunState;
use crate::wire_shapes::WaitingRequest;

/// What a look at a run found: that the node ended it, or when it is to
/// look again, if ever.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub ended: bool,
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

const PULL_MAX: u64 = 1_000;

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
    pub async fn settle(&self, run_id: &Id, stop: &CancellationToken) -> Done<Look> {
        let state = self.state(run_id, stop).await?;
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
            seen.inputs = Some(self.pending(run_id, stop).await?);
        }
        let due = unserved_due_in_ms(&state, &seen);
        if due.is_none_or(|due| due > 0) {
            return Ok(Look::again(due));
        }
        let lease = self.acquire(run_id, self.lease_ttl_ms, stop).await?;
        let LeaseAnswer::Held(held) = lease else {
            return Ok(Look::default());
        };
        // Left unfinished unless it is known to have no work left.
        let mut unfinished = true;
        let look = self
            .settle_held(run_id, held, abandoned.as_ref(), &mut unfinished, stop)
            .await;
        self.release(run_id, held, unfinished).await;
        look
    }

    async fn waiting(&self, run_id: &Id, stop: &CancellationToken) -> Done<Option<Waited>> {
        let waiting = asked(stop, self.inbox.waiting(only(run_id))).await?.pop();
        Ok(waiting.map(|run| Waited {
            waited_ms: run.waited_ms,
        }))
    }

    async fn pending(&self, run_id: &Id, stop: &CancellationToken) -> Done<Vec<NewInput>> {
        let req = PullRequest {
            run_id: run_id.clone(),
            max: PULL_MAX,
            wait_ms: None,
        };
        asked(stop, self.inbox.pull(req)).await
    }

    async fn ack(&self, run_id: &Id, ids: Vec<String>, stop: &CancellationToken) -> Done<()> {
        let ids = ids
            .into_iter()
            .filter_map(|id| crate::event::InputId::new(id).ok());
        let ack = AckRequest {
            run_id: run_id.clone(),
            input_ids: ids.collect(),
        };
        asked(stop, self.inbox.ack(ack)).await
    }

    /// Judged again under the lease: an executor may have led the run
    /// between the look and the lease.
    async fn settle_held(
        &self,
        run_id: &Id,
        held: u64,
        abandoned: Option<&Abandoned>,
        unfinished: &mut bool,
        stop: &CancellationToken,
    ) -> Done<Look> {
        let state = self.state(run_id, stop).await?;
        let inputs = self.pending(run_id, stop).await?;
        let left: Vec<String> = (inputs.iter())
            .filter(|input| is_unrecorded(&state, input))
            .map(|input| input.input_id().to_string())
            .collect();
        if !left.is_empty() {
            self.ack(run_id, left, stop).await?;
        }
        // Another lease since the look means someone took the run up.
        let kept = abandoned.filter(|run| held == run.lease + 1);
        let seen = Seen {
            held: false,
            abandoned: kept.map(abandoned_for),
            waiting: self.waiting(run_id, stop).await?,
            inputs: Some(inputs.clone()),
        };
        let verdict = unserved_verdict(&state, &seen);
        if verdict.append.is_empty() {
            *unfinished = working(&state, &inputs);
            return Ok(Look::again(unserved_due_in_ms(&state, &seen)));
        }
        let events = self.ending(&state, run_id, held, &verdict);
        let appended = self
            .append(run_id, Some(state.head), held, events, stop)
            .await?;
        if let AppendResult::Err(_) = appended {
            return Ok(Look::default());
        }
        *unfinished = false;
        self.ack(run_id, verdict.ack.clone(), stop).await?;
        self.unput(run_id, refused_spills(&verdict, &inputs), stop)
            .await?;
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
    ) -> Vec<Value> {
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
        verdict.append.iter().map(stamp).collect()
    }

    /// Deletes the blobs of inputs refused, but one some event names.
    async fn unput(&self, run_id: &Id, spilled: Vec<String>, stop: &CancellationToken) -> Done<()> {
        let Some(blobs) = self.blobs.as_deref().filter(|_| !spilled.is_empty()) else {
            return Ok(());
        };
        let log = self.log(run_id, stop).await?;
        let named = log.iter().flat_map(|event| entries(&to_json(event)));
        let named: HashSet<String> = named.map(|entry| entry.blob.to_string()).collect();
        let ids: Vec<String> = spilled
            .into_iter()
            .filter(|blob| !named.contains(blob))
            .collect();
        if !ids.is_empty() {
            blobs.delete(run_id, &Deleting::Only(ids))?;
        }
        Ok(())
    }
}
