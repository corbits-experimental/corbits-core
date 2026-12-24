//! Taking a run's content away (§3.7), under the run's lease. Each call it
//! makes may be made again, so a removal that failed part of the way is
//! finished by repeating it.

use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::lease::{Held, Left};
use super::state::Folded;
use super::{asked, events_of, tidied, Node, NodeError};
use crate::event::decision::ValueRef;
use crate::event::text::Principal;
use crate::event::{Decision, Event, Failure, Id, Payload};
use crate::node::erase::{
    delete_run, erase_run, erase_unnamed, plan_values, run_busy, Facts, Reconcile, Verdict,
    QUEUED_READ,
};
use crate::node::kept::Kept;
use crate::node::LeaseAnswer;
use crate::ports::{AppendResult, ReleaseRequest, ReleaseResult};

/// A removal reads a whole log and may delete many blobs.
const REMOVE_LEASE_TTL_MS: u64 = 30_000;

/// What to take of a run: [`values`](Self::values) or
/// [`named`](Self::named), the blobs it does not need, or all of it.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub enum Removal {
    /// Every value of an ended run, its events left.
    Values {
        /// Who asked, for the log to say.
        principal: Option<Principal>,
    },
    /// The values named, of a run that may still be running.
    Named {
        /// The values, at least one.
        values: Vec<ValueRef>,
        /// Who asked, for the log to say.
        principal: Option<Principal>,
    },
    /// The blobs no event and no queued input names.
    Unnamed,
    /// An ended run whole. Its id is never used again. A node with no blob
    /// store leaves whatever blobs another kept for it.
    Run,
}

impl Removal {
    /// Every value of an ended run, with no word of who asked.
    pub fn values() -> Self {
        Self::Values { principal: None }
    }

    /// These values, as [`Event::spilled`] gives them, or attached bytes, by a
    /// [`ValueRef::Bytes`] of their blob, with no word of who asked.
    pub fn named(values: impl IntoIterator<Item = ValueRef>) -> Self {
        Self::Named {
            values: values.into_iter().collect(),
            principal: None,
        }
    }

    /// The same, naming in the log who asked. [`Unnamed`](Self::Unnamed) and
    /// [`Run`](Self::Run) leave no record, and so no name.
    #[must_use]
    pub fn by(self, who: Principal) -> Self {
        let principal = Some(who);
        match self {
            Self::Values { .. } => Self::Values { principal },
            Self::Named { values, .. } => Self::Named { values, principal },
            unrecorded => unrecorded,
        }
    }
}

/// Forgets the state kept of a run however its removal ends: one that failed
/// or was dropped may have deleted content that state still holds.
struct Forget<'a> {
    states: &'a Kept<Folded>,
    run_id: &'a Id,
}

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        self.states.forget(self.run_id);
    }
}

fn has_ended(events: &[Event]) -> bool {
    let ends = |event: &Event| {
        matches!(
            event.payload,
            Payload::Decision(
                Decision::RunCompleted(_) | Decision::RunFailed(_) | Decision::RunCancelled(_)
            )
        )
    };
    events.iter().any(ends)
}

impl Node {
    /// Takes `what` of a run away for good, under the run's lease. An
    /// erasure is recorded in the log before the blobs of a run that goes on
    /// are deleted; a deleted run leaves nothing but its spent id.
    ///
    /// # Errors
    ///
    /// [`NodeError::Refused`] with `run-busy` while another holds the run,
    /// `run-live` when only an ended run can lose this, `value-in-use` or
    /// `invalid-request` for a value that cannot go, and `no-such-run`.
    /// [`NodeError::NoBlobStore`] for an erasure by a node without one.
    /// After any other error part of it may be gone, and a repeat finishes
    /// it.
    pub async fn remove(
        &self,
        run_id: &Id,
        what: &Removal,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        if matches!(what, Removal::Named { values, .. } if values.is_empty()) {
            let message = "name at least one value to erase";
            return Err(Failure::new("invalid-request", message).into());
        }
        if self.blobs.is_none() && !matches!(what, Removal::Run) {
            return Err(NodeError::NoBlobStore);
        }
        let _forget = Forget {
            states: &self.states,
            run_id,
        };
        match self.acquire(run_id, REMOVE_LEASE_TTL_MS, stop).await? {
            Err(lease) => {
                let verdict = self.judge(run_id, lease, &[], what, stop).await?;
                self.carry_out(run_id, None, &verdict, stop).await
            }
            Ok(mut held) => {
                let removed = self.remove_held(run_id, &mut held, what, stop).await;
                held.release(stop).await;
                removed
            }
        }
    }

    async fn remove_held(
        &self,
        run_id: &Id,
        held: &mut Held,
        what: &Removal,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let mut lease = LeaseAnswer::Held(held.number);
        let mut events = Vec::new();
        if self.fenced(run_id, held, stop).await? {
            events = self.read(run_id, None, stop).await?;
        } else {
            lease = LeaseAnswer::Busy;
        }
        // A run that goes on is to be offered to an executor again, and one
        // that ended is not, whatever comes of the removal.
        if has_ended(&events) {
            held.left = Left::Finished;
        }
        let verdict = self.judge(run_id, lease, &events, what, stop).await?;
        self.carry_out(run_id, Some(held), &verdict, stop).await
    }

    /// Fences the log before it is read, so no holder before this one
    /// appends what the removal would not see.
    async fn fenced(
        &self,
        run_id: &Id,
        held: &mut Held,
        stop: &CancellationToken,
    ) -> Result<bool, NodeError> {
        if asked(stop, self.log_store.head(run_id)).await? == 0 {
            held.left = Left::Finished;
            return Ok(true);
        }
        held.left = Left::Unfinished;
        let fence = self.append(run_id, None, held.number, Vec::new(), stop);
        Ok(matches!(fence.await?, AppendResult::Ok { .. }))
    }

    async fn judge(
        &self,
        run_id: &Id,
        lease: LeaseAnswer,
        events: &[Event],
        what: &Removal,
        stop: &CancellationToken,
    ) -> Result<Verdict, NodeError> {
        let deleting = matches!(what, Removal::Run) && lease == LeaseAnswer::Retired;
        let head = if deleting {
            Some(asked(stop, self.log_store.head(run_id)).await?)
        } else {
            None
        };
        let facts = Facts {
            run_id,
            lease,
            events,
            head,
        };
        let queue = self.queued(run_id, QUEUED_READ, stop);
        let over = self.spill_over;
        Ok(match what {
            Removal::Values { principal } => erase_run(&facts, principal.as_ref(), over),
            Removal::Run => delete_run(&facts),
            Removal::Unnamed if events.is_empty() => erase_unnamed(&facts, &[]),
            Removal::Unnamed => erase_unnamed(&facts, &queue.await?),
            Removal::Named { values, principal } => {
                let plan = match plan_values(&facts, values, over) {
                    Ok(plan) => plan,
                    Err(refused) => return Ok(refused.into()),
                };
                let queued = if plan.needs_queue() {
                    Some(queue.await?)
                } else {
                    None
                };
                plan.verdict(queued.as_deref(), principal.as_ref())
            }
        })
    }

    async fn carry_out(
        &self,
        run_id: &Id,
        mut held: Option<&mut Held>,
        verdict: &Verdict,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let lease = held.as_ref().map_or(0, |held| held.number);
        // Read as events before anything goes, so nothing is taken that the
        // log could not then say was.
        let record = match &verdict.append {
            Some(append) => {
                let stamp = |draft: &Value| self.stamped(run_id, lease, draft, &(self.ids)(), None);
                Some((append, events_of(append.events.iter().map(stamp))?))
            }
            None => None,
        };
        for call in &verdict.before {
            self.reconcile(run_id, held.as_deref_mut(), call, stop)
                .await?;
        }
        if let Some((append, events)) = record {
            let expected = Some(append.expected_seq);
            let appended = self.append(run_id, expected, lease, events, stop).await?;
            if let AppendResult::Err(_) = appended {
                return Err(append.refused.clone().into());
            }
        }
        for call in &verdict.reconcile {
            self.reconcile(run_id, held.as_deref_mut(), call, stop)
                .await?;
        }
        match &verdict.refused {
            Some(refused) => Err(refused.clone().into()),
            None => Ok(()),
        }
    }

    async fn reconcile(
        &self,
        run_id: &Id,
        held: Option<&mut Held>,
        call: &Reconcile,
        stop: &CancellationToken,
    ) -> Result<(), NodeError> {
        let blobs = self.blob_store();
        match call {
            // Not given up at once when stopped: the caller could not tell a
            // retired run from one it may still use.
            Reconcile::LeaseRetire => {
                let Some(held) = held else {
                    return Err(run_busy(run_id).into());
                };
                let retire = ReleaseRequest {
                    run_id: run_id.clone(),
                    lease: held.number,
                    unfinished: false,
                    retire: true,
                };
                let retired = tidied(stop, self.lease.release(retire)).await;
                if let ReleaseResult::Lost = retired.ok_or(NodeError::Aborted)?? {
                    return Err(run_busy(run_id).into());
                }
                held.retired();
            }
            Reconcile::InboxClose => asked(stop, self.inbox.close(run_id)).await?,
            Reconcile::InboxDelete => asked(stop, self.inbox.delete(run_id)).await?,
            Reconcile::LogDelete => asked(stop, self.log_store.delete(run_id)).await?,
            Reconcile::BlobsClose => {
                if let Some(blobs) = blobs {
                    asked(stop, blobs.close(run_id)).await?;
                }
            }
            Reconcile::BlobsDelete(which) => {
                if let Some(blobs) = blobs {
                    asked(stop, blobs.delete(run_id, which)).await?;
                }
            }
        }
        Ok(())
    }
}
