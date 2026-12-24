//! A run's lease while an executor drives it (§5.1): renewed at half its
//! time, let go when it cannot be confirmed held.

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::pin::pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::task::JoinSet;
use tokio::time::{interval_at, sleep_until, timeout_at, Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use super::{Executor, ExecutorError};
use crate::event::Id;
use crate::ports::{
    AcquireRequest, AcquireResult, Lease, ReleaseRequest, RenewRequest, RenewResult,
};

/// An executor's own leases that no store confirmed released, by run: each
/// is renewed when its run is next taken, not waited out.
#[derive(Clone, Default)]
pub(super) struct Kept(Arc<Mutex<HashMap<Id, u64>>>);

impl Kept {
    fn leases(&self) -> std::sync::MutexGuard<'_, HashMap<Id, u64>> {
        // An insert or a removal leaves the map whole, whoever panicked.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps the newest lease of the run: a `run` dropped after the next
    /// one took the run holds an older one, which no store renews.
    fn put(&self, run_id: &Id, lease: u64) {
        let mut leases = self.leases();
        let kept = leases.entry(run_id.clone()).or_insert(lease);
        *kept = lease.max(*kept);
    }

    /// Takes a run's lease out, so only one `run` renews it. It is put back
    /// unless the store answers for it.
    fn take(&self, run_id: &Id) -> Option<Unanswered> {
        let lease = self.leases().remove(run_id)?;
        Some(Unanswered {
            kept: self.clone(),
            run_id: run_id.clone(),
            lease,
            answered: false,
        })
    }
}

struct Unanswered {
    kept: Kept,
    run_id: Id,
    lease: u64,
    answered: bool,
}

impl Drop for Unanswered {
    fn drop(&mut self) {
        if !self.answered {
            self.kept.put(&self.run_id, self.lease);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Hold {
    Held,
    /// Not confirmed before it ran out: it may still be this executor's.
    Unconfirmed,
    /// Another holder's, or given back.
    Gone,
}

struct Shared {
    halt: CancellationToken,
    renewing: CancellationToken,
    /// How the lease is held, and until when the store said so.
    held: Mutex<(Hold, Instant)>,
    port: Arc<dyn Lease>,
    run_id: Id,
    lease: u64,
    ttl: Duration,
}

/// A lease this executor holds. Dropped without a release, whether its
/// `run` was dropped or panicked, it is renewed no more, its calls are
/// halted, and it is kept for the executor's next `run`.
pub(super) struct HeldLease {
    pub lease: u64,
    /// Cancelled once the lease is lost or the executor stopped: nothing
    /// more is appended under it.
    pub halt: CancellationToken,
    shared: Arc<Shared>,
    kept: Kept,
}

impl HeldLease {
    /// The lease of the run, its own from before when that still renews.
    /// `None`: another executor holds it, or the run was deleted.
    pub async fn take(executor: &Executor, run_id: &Id) -> Result<Option<Self>, ExecutorError> {
        if executor.halt.is_cancelled() {
            return Err(ExecutorError::Stopped);
        }
        let (start, ttl) = (Instant::now(), executor.options.lease_ttl);
        let mut acquiring = pin!(acquire(executor, run_id));
        let taken = tokio::select! {
            biased;
            () = executor.halt.cancelled() => {
                // The store may have granted it already: no other executor
                // could take the run until a lease nobody holds ran out.
                let given_back = async {
                    if let Ok(Some(lease)) = acquiring.await {
                        let release = release_request(run_id, lease, true);
                        let _ = executor.options.lease.release(release).await;
                    }
                };
                let _ = timeout_at(start + ttl, given_back).await;
                return Err(ExecutorError::Stopped);
            }
            taken = &mut acquiring => taken?,
        };
        let Some(lease) = taken else {
            return Ok(None);
        };
        let halt = executor.halt.child_token();
        let shared = Arc::new(Shared {
            renewing: halt.child_token(),
            halt: halt.clone(),
            held: Mutex::new((Hold::Held, start + ttl)),
            port: executor.options.lease.clone(),
            run_id: run_id.clone(),
            lease,
            ttl,
        });
        tokio::spawn(shared.clone().renew_each());
        Ok(Some(Self {
            lease,
            halt,
            shared,
            kept: executor.leases.clone(),
        }))
    }

    /// The store refused what only the holder may do.
    pub fn refused(&self) {
        self.shared.lose(Hold::Gone);
    }

    /// Whether nothing more may be done under the lease: it was lost, the
    /// executor stopped, or it is past the last expiry the store confirmed.
    pub fn halted(&self) -> bool {
        self.shared.lapse();
        self.halt.is_cancelled()
    }

    /// Gives the lease back. One this executor cannot tell is given back is
    /// kept, to renew when it next takes the run.
    pub async fn release(self, unfinished: bool) {
        let shared = &self.shared;
        shared.renewing.cancel();
        let (hold, expires) = *shared.held();
        if hold != Hold::Held {
            return;
        }
        let release = release_request(&shared.run_id, self.lease, unfinished);
        // Past its expiry there is nothing left to give back.
        let released = timeout_at(expires, shared.port.release(release)).await;
        if matches!(released, Ok(Ok(_))) {
            shared.held().0 = Hold::Gone;
        }
    }
}

impl Drop for HeldLease {
    fn drop(&mut self) {
        self.halt.cancel();
        if self.shared.held().0 != Hold::Gone {
            self.kept.put(&self.shared.run_id, self.lease);
        }
    }
}

impl Shared {
    fn held(&self) -> std::sync::MutexGuard<'_, (Hold, Instant)> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn lose(&self, how: Hold) {
        let mut held = self.held();
        if held.0 != Hold::Gone {
            held.0 = how;
        }
        self.halt.cancel();
    }

    fn lapse(&self) {
        let expires = self.held().1;
        if Instant::now() >= expires && !self.renewing.is_cancelled() {
            self.lose(Hold::Unconfirmed);
        }
    }

    /// Renews at half the lease's time until it is let go or lost. A lease
    /// runs out its time after the last request that took or renewed it was
    /// sent.
    async fn renew_each(self: Arc<Self>) {
        let every = (self.ttl / 2).max(Duration::from_millis(1));
        let mut ticks = interval_at(Instant::now() + every, every);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        // Several, so an unanswered renewal delays no later one.
        let mut sent = JoinSet::new();
        loop {
            let expires = self.held().1;
            tokio::select! {
                biased;
                () = self.renewing.cancelled() => return,
                Some(renewed) = sent.join_next() => match renewed {
                    Ok((at, Ok(RenewResult::Renewed { .. }))) => {
                        let mut held = self.held();
                        held.1 = held.1.max(at + self.ttl);
                    }
                    Ok((_, Ok(RenewResult::Lost))) => return self.lose(Hold::Gone),
                    Ok((_, Err(_))) | Err(_) => return self.lose(Hold::Unconfirmed),
                },
                () = sleep_until(expires) => return self.lose(Hold::Unconfirmed),
                _ = ticks.tick() => {
                    let (port, at) = (self.port.clone(), Instant::now());
                    let renew = renew_request(&self.run_id, self.lease, self.ttl);
                    sent.spawn(async move { (at, port.renew(renew).await) });
                }
            }
        }
    }
}

fn millis(ttl: Duration) -> NonZeroU64 {
    let ms = u64::try_from(ttl.as_millis()).unwrap_or(u64::MAX);
    NonZeroU64::new(ms).unwrap_or(NonZeroU64::MIN)
}

fn renew_request(run_id: &Id, lease: u64, ttl: Duration) -> RenewRequest {
    RenewRequest {
        run_id: run_id.clone(),
        lease,
        ttl_ms: millis(ttl),
    }
}

fn release_request(run_id: &Id, lease: u64, unfinished: bool) -> ReleaseRequest {
    ReleaseRequest {
        run_id: run_id.clone(),
        lease,
        unfinished,
        retire: false,
    }
}

async fn acquire(executor: &Executor, run_id: &Id) -> Result<Option<u64>, ExecutorError> {
    let options = &executor.options;
    if let Some(mut own) = executor.leases.take(run_id) {
        let renew = renew_request(run_id, own.lease, options.lease_ttl);
        let renewed = options.lease.renew(renew).await?;
        own.answered = true;
        if matches!(renewed, RenewResult::Renewed { .. }) {
            return Ok(Some(own.lease));
        }
    }
    let acquire = AcquireRequest {
        run_id: run_id.clone(),
        executor_id: options.executor_id.clone(),
        ttl_ms: millis(options.lease_ttl),
    };
    Ok(match options.lease.acquire(acquire).await? {
        AcquireResult::Acquired { lease, .. } => Some(lease),
        AcquireResult::Held { .. } | AcquireResult::Retired => None,
    })
}
