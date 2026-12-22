//! Who holds each run, and which runs were left unfinished.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use async_trait::async_trait;
use tokio::sync::Notify;

use super::{index, now_ms, until_due};
use crate::event::{Id, IsoTime, Name};
use crate::ports::{
    Abandoned, AcquireRequest, AcquireResult, False, Holder, Lease, LeaseLost, NodeLease, PortCall,
    ReleaseRequest, ReleaseResult, RenewRequest, RenewResult, True,
};
use crate::time::{iso_ms, system_clock, Clock};
use crate::wire_shapes::WaitingRequest;

/// When a run stops being held, or since when it waits for an executor.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Until {
    /// Given back finished: no one waits.
    Finished,
    At(i64),
    /// Its id is never leased again.
    Retired,
}

struct Row {
    executor_id: Option<Name>,
    lease: u64,
    until: Until,
}

impl Row {
    fn holder(&self, now: i64) -> Option<Holder> {
        let executor_id = self.executor_id.clone()?;
        let Until::At(expires) = self.until else {
            return None;
        };
        (expires > now).then(|| Holder {
            executor_id,
            lease: self.lease,
            expires_at: iso_ms(expires),
        })
    }
}

pub struct MemoryLease {
    rows: Mutex<HashMap<Id, Row>>,
    left: Notify,
    clock: Clock,
}

impl Default for MemoryLease {
    fn default() -> Self {
        Self::new(system_clock())
    }
}

impl MemoryLease {
    pub fn new(clock: Clock) -> Self {
        Self {
            rows: Mutex::default(),
            left: Notify::new(),
            clock,
        }
    }

    fn rows(&self) -> MutexGuard<'_, HashMap<Id, Row>> {
        self.rows.lock().expect("the lease is never poisoned")
    }

    fn expiry(&self, ttl_ms: u64) -> (Until, IsoTime) {
        let ttl = i64::try_from(ttl_ms).unwrap_or(i64::MAX);
        let expires = now_ms(&self.clock).saturating_add(ttl);
        (Until::At(expires), iso_ms(expires))
    }

    /// The time until the next lease held now runs out.
    fn next_expiry(&self) -> Option<i64> {
        let now = now_ms(&self.clock);
        let rows = self.rows();
        let held = rows.values().filter(|row| row.holder(now).is_some());
        let times = held.filter_map(|row| match row.until {
            Until::At(expires) => Some(expires - now),
            Until::Finished | Until::Retired => None,
        });
        times.min()
    }
}

#[async_trait]
impl Lease for MemoryLease {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        let now = now_ms(&self.clock);
        let mut rows = self.rows();
        let row = rows.get(&req.run_id);
        if row.is_some_and(|row| row.until == Until::Retired) {
            return Ok(AcquireResult::Retired {
                ok: False,
                retired: True,
            });
        }
        if let Some(holder) = row.and_then(|row| row.holder(now)) {
            return Ok(AcquireResult::Held {
                ok: False,
                held_by: holder.executor_id,
            });
        }
        let lease = row.map_or(0, |row| row.lease) + 1;
        let (until, expires_at) = self.expiry(req.ttl_ms);
        let row = Row {
            executor_id: Some(req.executor_id),
            lease,
            until,
        };
        rows.insert(req.run_id, row);
        Ok(AcquireResult::Acquired {
            ok: True,
            lease,
            expires_at,
        })
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        let now = now_ms(&self.clock);
        let mut rows = self.rows();
        let row = rows
            .get_mut(&req.run_id)
            .filter(|row| row.lease == req.lease && row.holder(now).is_some());
        Ok(match row {
            Some(row) => {
                let (until, expires_at) = self.expiry(req.ttl_ms);
                row.until = until;
                RenewResult::Renewed {
                    ok: True,
                    expires_at,
                }
            }
            None => RenewResult::Lost {
                ok: False,
                error: LeaseLost::LeaseLost,
            },
        })
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        let now = now_ms(&self.clock);
        let mut rows = self.rows();
        let row = rows.get_mut(&req.run_id);
        let Some(row) = row.filter(|row| row.lease == req.lease) else {
            return Ok(ReleaseResult::Lost {
                ok: False,
                error: LeaseLost::LeaseLost,
            });
        };
        // Given back once already, unless it is now to be retired.
        if row.executor_id.take().is_some() || req.retire {
            row.until = match (req.retire, req.unfinished) {
                (true, _) => Until::Retired,
                (false, true) => Until::At(now),
                (false, false) => Until::Finished,
            };
            if req.unfinished {
                self.left.notify_waiters();
            }
        }
        Ok(ReleaseResult::Released { ok: True })
    }
}

#[async_trait]
impl NodeLease for MemoryLease {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        let now = now_ms(&self.clock);
        let rows = self.rows();
        let asked = |run_id: &Id| req.run_id.as_ref().is_none_or(|only| only == run_id);
        let mut left: Vec<Abandoned> = (rows.iter())
            .filter(|(run_id, _)| asked(run_id))
            .filter_map(|(run_id, row)| match row.until {
                Until::At(since) if since <= now => Some(Abandoned {
                    run_id: run_id.clone(),
                    lease: row.lease,
                    waited_ms: now - since,
                }),
                _ => None,
            })
            .collect();
        left.sort_by_key(|run| std::cmp::Reverse(run.waited_ms));
        left.truncate(index(req.limit.get()));
        Ok(left)
    }

    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        let now = now_ms(&self.clock);
        Ok(self.rows().get(run_id).and_then(|row| row.holder(now)))
    }

    async fn listen(&self) -> PortCall<()> {
        let left = self.left.notified();
        tokio::select! {
            () = left => {}
            () = until_due(self.next_expiry()) => {}
        }
        Ok(())
    }
}
