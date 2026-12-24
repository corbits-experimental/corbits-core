//! Who holds each run, and which runs were left unfinished.

use std::collections::HashMap;
use std::fmt;
use std::num::NonZeroU64;
use std::sync::{Mutex, MutexGuard, PoisonError};

use async_trait::async_trait;
use tokio::sync::Notify;
use tokio::time::Instant;

use super::{index, instant_in, now_ms, until};
use crate::event::{Id, Name};
use crate::ports::{
    Abandoned, AcquireRequest, AcquireResult, Holder, Lease, Listening, NodeLease, PortCall,
    ReleaseRequest, ReleaseResult, RenewRequest, RenewResult, WaitingRequest,
};
use crate::time::{iso_ms, system_clock, Clock};

/// The end of the year 9999, the last instant the protocol can spell. A
/// lease for longer runs out then.
const LAST_MS: i64 = 253_402_300_799_999;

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
    /// Who holds the run at `now`, and when that lease runs out.
    fn held(&self, now: i64) -> Option<(&Name, i64)> {
        let expires = self.expires()?;
        Some((self.executor_id.as_ref()?, expires)).filter(|_| expires > now)
    }

    /// When a lease that was not given back runs out, or did.
    fn expires(&self) -> Option<i64> {
        match self.until {
            Until::At(expires) if self.executor_id.is_some() => Some(expires),
            _ => None,
        }
    }
}

/// Each run's lease, in memory. It keeps a run's last lease after the run is
/// given back, so the next is numbered above it, and a retired run's for as
/// long as it lives.
pub struct MemoryLease {
    rows: Mutex<HashMap<Id, Row>>,
    /// A run was given back unfinished.
    left: Notify,
    /// A lease may run out sooner than any did.
    sooner: Notify,
    clock: Clock,
}

impl Default for MemoryLease {
    fn default() -> Self {
        Self::new(system_clock())
    }
}

impl fmt::Debug for MemoryLease {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MemoryLease").finish_non_exhaustive()
    }
}

fn expiry(now: i64, ttl_ms: NonZeroU64) -> i64 {
    now.saturating_add_unsigned(ttl_ms.get()).min(LAST_MS)
}

impl MemoryLease {
    /// A store of no leases, whose leases run out by `clock`.
    pub fn new(clock: Clock) -> Self {
        Self {
            rows: Mutex::default(),
            left: Notify::new(),
            sooner: Notify::new(),
            clock,
        }
    }

    fn rows(&self) -> MutexGuard<'_, HashMap<Id, Row>> {
        self.rows.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// When the first lease to run out after `since` does. It may have by
    /// now.
    fn next_expiry(&self, since: i64) -> Option<Instant> {
        let now = now_ms(&self.clock);
        let rows = self.rows();
        let expiries = rows.values().filter_map(Row::expires);
        let next = expiries.filter(|expires| *expires > since).min()?;
        instant_in(u64::try_from(next.saturating_sub(now)).unwrap_or(0))
    }
}

#[async_trait]
impl Lease for MemoryLease {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        let now = now_ms(&self.clock);
        let expires = expiry(now, req.ttl_ms);
        let mut rows = self.rows();
        let row = rows.get(&req.run_id);
        if row.is_some_and(|row| row.until == Until::Retired) {
            return Ok(AcquireResult::Retired);
        }
        if let Some((holder, _)) = row.and_then(|row| row.held(now)) {
            let held_by = holder.clone();
            return Ok(AcquireResult::Held { held_by });
        }
        let lease = row.map_or(0, |row| row.lease) + 1;
        let row = Row {
            executor_id: Some(req.executor_id),
            lease,
            until: Until::At(expires),
        };
        rows.insert(req.run_id, row);
        self.sooner.notify_waiters();
        Ok(AcquireResult::Acquired {
            lease,
            expires_at: iso_ms(expires),
        })
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        let now = now_ms(&self.clock);
        let expires = expiry(now, req.ttl_ms);
        let mut rows = self.rows();
        let row = rows
            .get_mut(&req.run_id)
            .filter(|row| row.lease == req.lease && row.held(now).is_some());
        let Some(row) = row else {
            return Ok(RenewResult::Lost);
        };
        row.until = Until::At(expires);
        self.sooner.notify_waiters();
        Ok(RenewResult::Renewed {
            expires_at: iso_ms(expires),
        })
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        let now = now_ms(&self.clock);
        let mut rows = self.rows();
        let row = rows.get_mut(&req.run_id);
        let Some(row) = row.filter(|row| row.lease == req.lease) else {
            return Ok(ReleaseResult::Lost);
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
        Ok(ReleaseResult::Released)
    }
}

#[async_trait]
impl NodeLease for MemoryLease {
    async fn abandoned(&self, req: WaitingRequest) -> PortCall<Vec<Abandoned>> {
        let now = now_ms(&self.clock);
        let rows = self.rows();
        let left = |(run_id, row): (&Id, &Row)| match row.until {
            Until::At(since) if since <= now => Some(Abandoned {
                run_id: run_id.clone(),
                lease: row.lease,
                waited_ms: now.saturating_sub(since),
            }),
            _ => None,
        };
        let mut left: Vec<Abandoned> = match &req.run_id {
            Some(only) => {
                let run = rows.get_key_value(only);
                run.and_then(left).into_iter().collect()
            }
            None => rows.iter().filter_map(left).collect(),
        };
        left.sort_by_key(|run| std::cmp::Reverse(run.waited_ms));
        left.truncate(index(req.limit.get()));
        Ok(left)
    }

    async fn holder(&self, run_id: &Id) -> PortCall<Option<Holder>> {
        let now = now_ms(&self.clock);
        let rows = self.rows();
        Ok(rows.get(run_id).and_then(|row| {
            let (executor_id, expires) = row.held(now)?;
            Some(Holder {
                executor_id: executor_id.clone(),
                lease: row.lease,
                expires_at: iso_ms(expires),
            })
        }))
    }

    fn listen(&self) -> Listening<'_> {
        // Told of a change from here on, polled or not.
        let left = self.left.notified();
        let mut sooner = self.sooner.notified();
        let since = now_ms(&self.clock);
        let mut next = self.next_expiry(since);
        Box::pin(async move {
            tokio::pin!(left);
            loop {
                tokio::select! {
                    () = &mut left => return Ok(()),
                    () = until(next) => return Ok(()),
                    () = sooner => {}
                }
                sooner = self.sooner.notified();
                next = self.next_expiry(since);
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::time::timeout;

    use super::*;

    fn run(id: &str) -> Id {
        Id::new(id).unwrap()
    }

    fn acquire(id: &str, ttl_ms: u64) -> AcquireRequest {
        let ttl_ms = NonZeroU64::new(ttl_ms).unwrap();
        AcquireRequest::new(run(id), Name::new("a").unwrap(), ttl_ms)
    }

    /// A store whose clock moves with the runtime's.
    fn store() -> MemoryLease {
        let start = Instant::now();
        MemoryLease::new(Arc::new(move || {
            iso_ms(i64::try_from(start.elapsed().as_millis()).unwrap())
        }))
    }

    /// How long `listening` takes to return, or `None` for a minute.
    async fn waited(listening: Listening<'_>) -> Option<Duration> {
        let start = Instant::now();
        let heard = timeout(Duration::from_secs(60), listening).await.ok()?;
        heard.unwrap();
        Some(start.elapsed())
    }

    #[tokio::test]
    async fn a_lease_for_ever_runs_out_when_time_as_it_is_spelled_does() {
        let lease = MemoryLease::default();
        for id in ["run-1", "run-2"] {
            let held = lease.acquire(acquire(id, u64::MAX)).await.unwrap();
            let AcquireResult::Acquired { lease, expires_at } = held else {
                panic!("{held:?}");
            };
            assert_eq!(lease, 1);
            assert_eq!(expires_at.as_str(), "9999-12-31T23:59:59.999Z");
        }
        let renew = RenewRequest::new(run("run-1"), 1, NonZeroU64::MAX);
        let renewed = lease.renew(renew).await.unwrap();
        assert!(matches!(renewed, RenewResult::Renewed { .. }));
    }

    #[tokio::test(start_paused = true)]
    async fn a_listener_hears_of_a_lease_taken_after_it_began() {
        let lease = store();
        let (heard, ()) = tokio::join!(waited(lease.listen()), async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            lease.acquire(acquire("run-1", 1_000)).await.unwrap();
            tokio::time::sleep(Duration::from_millis(10)).await;
            lease.acquire(acquire("run-2", 100)).await.unwrap();
        });
        // Not when a run is taken, but when the first lease runs out.
        assert_eq!(heard, Some(Duration::from_millis(120)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_listener_hears_of_a_renewal_that_ends_sooner() {
        let lease = store();
        lease.acquire(acquire("run-1", 30_000)).await.unwrap();
        let listening = lease.listen();
        let sooner = RenewRequest::new(run("run-1"), 1, NonZeroU64::new(50).unwrap());
        lease.renew(sooner).await.unwrap();
        assert_eq!(waited(listening).await, Some(Duration::from_millis(50)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_listener_hears_of_what_came_before_it_was_polled() {
        let lease = store();
        lease.acquire(acquire("run-1", 30_000)).await.unwrap();
        let listening = lease.listen();
        let release = ReleaseRequest::new(run("run-1"), 1).unfinished(true);
        lease.release(release).await.unwrap();
        assert_eq!(waited(listening).await, Some(Duration::ZERO));

        let listening = lease.listen();
        lease.acquire(acquire("run-2", 50)).await.unwrap();
        tokio::time::advance(Duration::from_millis(80)).await;
        let heard = waited(listening).await.unwrap();
        assert!(heard <= Duration::from_millis(1), "{heard:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_listener_is_left_waiting_when_no_run_is_abandoned() {
        let lease = store();
        let listening = lease.listen();
        lease.acquire(acquire("run-1", 50)).await.unwrap();
        let release = ReleaseRequest::new(run("run-1"), 1);
        lease.release(release).await.unwrap();
        assert_eq!(waited(listening).await, None);
    }

    #[test]
    fn a_wait_may_begin_where_no_runtime_is() {
        drop(store().listen());
    }
}
