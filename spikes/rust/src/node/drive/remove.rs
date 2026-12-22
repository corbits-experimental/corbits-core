//! Taking a run's content away (§3.7), under the run's lease. Each call it
//! makes may be made again, so a removal that failed part of the way is
//! finished by repeating it.

use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{asked, run_id_of, Done, Node};
use crate::blobs::store::Deleting;
use crate::event::decision::ValueRef;
use crate::event::{Event, Failure, Id};
use crate::node::erase::{
    delete_run, erase_run, erase_unnamed, erase_values, plan_values, run_busy, Facts, Reconcile,
    Verdict, QUEUED_READ,
};
use crate::node::LeaseAnswer;
use crate::ports::{AppendResult, PullRequest, ReleaseRequest, ReleaseResult};

/// A removal reads a whole log and may delete many blobs.
const REMOVE_LEASE_TTL_MS: u64 = 30_000;

/// What to take of a run.
#[derive(Clone, Debug)]
pub enum Removal {
    /// Every value of an ended run, its events left.
    Values { principal: Option<String> },
    /// The values named.
    Some {
        values: Vec<ValueRef>,
        principal: Option<String>,
    },
    /// The blobs no event and no queued input names.
    Unnamed,
    /// An ended run whole. Its id is never used again.
    Run,
}

impl Node {
    pub async fn remove(
        &self,
        run_id: &str,
        what: &Removal,
        stop: &CancellationToken,
    ) -> Done<Result<(), Failure>> {
        if matches!(what, Removal::Some { values, .. } if values.is_empty()) {
            let message = "name at least one value to erase";
            return Ok(Err(Failure::new("invalid-request", message)));
        }
        let run_id = match run_id_of(run_id) {
            Ok(run_id) => run_id,
            Err(refused) => return Ok(Err(refused)),
        };
        let lease = self.acquire(&run_id, REMOVE_LEASE_TTL_MS, stop).await?;
        let removed = self.remove_under(&run_id, lease, what, stop).await;
        if let LeaseAnswer::Held(held) = lease {
            self.release(&run_id, held, false).await;
        }
        removed
    }

    async fn remove_under(
        &self,
        run_id: &Id,
        lease: LeaseAnswer,
        what: &Removal,
        stop: &CancellationToken,
    ) -> Done<Result<(), Failure>> {
        let (lease, held) = match lease {
            LeaseAnswer::Held(held) if self.fenced(run_id, held, stop).await? => (lease, held),
            LeaseAnswer::Held(_) => (LeaseAnswer::Busy, 0),
            other => (other, 0),
        };
        let verdict = self.judge(run_id, lease, what, stop).await?;
        for call in &verdict.before {
            if let Err(refused) = self.reconcile(run_id, held, call, stop).await? {
                return Ok(Err(refused));
            }
        }
        if let Some(append) = &verdict.append {
            let stamp = |draft: &Value| self.stamped(run_id, held, draft, &(self.ids)(), None);
            let events = append.events.iter().map(stamp).collect();
            let expected = Some(append.expected_seq);
            let appended = self.append(run_id, expected, held, events, stop).await?;
            if let AppendResult::Err(_) = appended {
                return Ok(Err(append.refused.clone()));
            }
        }
        for call in &verdict.reconcile {
            if let Err(refused) = self.reconcile(run_id, held, call, stop).await? {
                return Ok(Err(refused));
            }
        }
        Ok(verdict.refused.map_or(Ok(()), Err))
    }

    /// Fences the log before it is read, so no holder before this one
    /// appends what the removal would not see.
    async fn fenced(&self, run_id: &Id, held: u64, stop: &CancellationToken) -> Done<bool> {
        if asked(stop, self.log_store.head(run_id)).await? == 0 {
            return Ok(true);
        }
        let fence = self.append(run_id, None, held, Vec::new(), stop).await?;
        Ok(matches!(fence, AppendResult::Ok { .. }))
    }

    async fn judge(
        &self,
        run_id: &Id,
        lease: LeaseAnswer,
        what: &Removal,
        stop: &CancellationToken,
    ) -> Done<Verdict> {
        let events: Vec<Event> = match lease {
            LeaseAnswer::Held(_) => self.log(run_id, stop).await?,
            LeaseAnswer::Busy | LeaseAnswer::Retired => Vec::new(),
        };
        let deleting = matches!(what, Removal::Run) && lease == LeaseAnswer::Retired;
        let head = if deleting {
            Some(asked(stop, self.log_store.head(run_id)).await?)
        } else {
            None
        };
        let facts = Facts {
            run_id,
            lease,
            events: &events,
            head,
        };
        let over = self.spill_over;
        Ok(match what {
            Removal::Values { principal } => erase_run(&facts, principal.as_deref(), over),
            Removal::Run => delete_run(&facts),
            Removal::Unnamed if events.is_empty() => erase_unnamed(&facts, &[]),
            Removal::Unnamed => erase_unnamed(&facts, &self.queued(run_id, stop).await?),
            Removal::Some { values, principal } => {
                let plan = match plan_values(&facts, values, over) {
                    Ok(plan) => plan,
                    Err(refused) => return Ok(refused.into()),
                };
                let queued = if plan.needs_queue() {
                    self.queued(run_id, stop).await?
                } else {
                    Vec::new()
                };
                erase_values(&facts, &plan, values, &queued, principal.as_deref())
            }
        })
    }

    async fn queued(&self, run_id: &Id, stop: &CancellationToken) -> Done<Vec<Value>> {
        let req = PullRequest {
            run_id: run_id.clone(),
            max: QUEUED_READ as u64,
            wait_ms: None,
        };
        let inputs = asked(stop, self.inbox.pull(req)).await?;
        Ok(inputs
            .iter()
            .map(|input| input.as_value().clone())
            .collect())
    }

    async fn reconcile(
        &self,
        run_id: &Id,
        held: u64,
        call: &Reconcile,
        stop: &CancellationToken,
    ) -> Done<Result<(), Failure>> {
        let blobs = self.blobs.as_deref();
        match call {
            // Not given up part of the way: the caller could not tell a
            // retired run from one it may still use.
            Reconcile::LeaseRetire => {
                let retire = ReleaseRequest {
                    run_id: run_id.clone(),
                    lease: held,
                    unfinished: false,
                    retire: true,
                };
                let retired = self.lease.release(retire).await?;
                if let ReleaseResult::Lost { .. } = retired {
                    return Ok(Err(run_busy(run_id)));
                }
            }
            Reconcile::InboxClose => asked(stop, self.inbox.close(run_id)).await?,
            Reconcile::InboxDelete => asked(stop, self.inbox.delete(run_id)).await?,
            Reconcile::LogDelete => asked(stop, self.log_store.delete(run_id)).await?,
            Reconcile::BlobsClose => {
                asked(stop, async {
                    blobs.map_or(Ok(()), |blobs| blobs.close(run_id))
                })
                .await?;
            }
            Reconcile::BlobsDelete { ids, except } => {
                let which = match (ids, except) {
                    (_, Some(except)) => Deleting::Except(except.clone()),
                    (Some(ids), None) => Deleting::Only(ids.clone()),
                    (None, None) => Deleting::All,
                };
                let delete = async { blobs.map_or(Ok(()), |blobs| blobs.delete(run_id, &which)) };
                asked(stop, delete).await?;
            }
        }
        Ok(Ok(()))
    }
}
