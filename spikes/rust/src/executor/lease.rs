//! A run's lease while an executor drives it (§5.1): renewed at half its
//! time, let go when it cannot be confirmed held.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::{interval_at, Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use super::{Executor, ExecutorError};
use crate::event::Id;
use crate::ports::{
    AcquireRequest, AcquireResult, Lease, ReleaseRequest, RenewRequest, RenewResult,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Hold {
    #[default]
    Held,
    /// Neither renewed nor refused before it ran out: it may still be this
    /// executor's.
    Unconfirmed,
    /// Another holder's.
    Gone,
}

pub(super) struct HeldLease {
    pub lease: u64,
    /// Cancelled once the lease is lost or the executor stopped: nothing
    /// more is appended under it.
    pub halt: CancellationToken,
    renewing: CancellationToken,
    hold: Mutex<Hold>,
    expires: Mutex<Instant>,
    port: Arc<dyn Lease>,
    kept: Arc<Mutex<HashMap<Id, u64>>>,
    run_id: Id,
    ttl_ms: u64,
}

impl HeldLease {
    /// The lease of the run, its own from before when that still renews.
    /// `None`: another executor holds it, or the run was deleted.
    pub async fn take(
        executor: &Executor,
        run_id: &Id,
    ) -> Result<Option<Arc<Self>>, ExecutorError> {
        let start = Instant::now();
        let taken = tokio::select! {
            biased;
            () = executor.halt.cancelled() => return Err(ExecutorError::Stopped),
            taken = acquire(executor, run_id) => taken?,
        };
        let Some(lease) = taken else {
            return Ok(None);
        };
        let ttl_ms = executor.options.lease_ttl_ms;
        let ttl = Duration::from_millis(ttl_ms);
        let halt = executor.halt.child_token();
        let held = Arc::new(Self {
            lease,
            renewing: halt.child_token(),
            halt,
            hold: Mutex::default(),
            expires: Mutex::new(start + ttl),
            port: executor.options.lease.clone(),
            kept: executor.leases.clone(),
            run_id: run_id.clone(),
            ttl_ms,
        });
        tokio::spawn(
            held.clone()
                .renew_each((ttl / 2).max(Duration::from_millis(1))),
        );
        Ok(Some(held))
    }

    async fn renew_each(self: Arc<Self>, every: Duration) {
        let mut ticks = interval_at(Instant::now() + every, every);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                () = self.renewing.cancelled() => return,
                // On its own, so an unanswered renewal delays no later one.
                _ = ticks.tick() => tokio::spawn(self.clone().renew()),
            };
        }
    }

    async fn renew(self: Arc<Self>) {
        let sent = Instant::now();
        if sent >= *self.expires.lock().expect("never poisoned") {
            self.lose(Hold::Unconfirmed);
            return;
        }
        let ttl_ms = self.ttl_ms;
        let renew = RenewRequest {
            run_id: self.run_id.clone(),
            lease: self.lease,
            ttl_ms,
        };
        let renewed = tokio::select! {
            () = self.renewing.cancelled() => return,
            renewed = self.port.renew(renew) => renewed,
        };
        match renewed {
            Ok(RenewResult::Renewed { .. }) => {
                let mut expires = self.expires.lock().expect("never poisoned");
                *expires = (*expires).max(sent + Duration::from_millis(ttl_ms));
            }
            Ok(RenewResult::Lost { .. }) => self.lose(Hold::Gone),
            Err(_) if self.renewing.is_cancelled() => {}
            Err(_) => self.lose(Hold::Unconfirmed),
        }
    }

    fn lose(&self, how: Hold) {
        let mut hold = self.hold.lock().expect("never poisoned");
        if *hold != Hold::Gone {
            *hold = how;
        }
        self.halt.cancel();
    }

    /// The store refused what only the holder may do.
    pub fn refused(&self) {
        self.lose(Hold::Gone);
    }

    /// Gives the lease back. One this executor cannot tell is given back is
    /// kept, to renew when it next takes the run.
    pub async fn release(&self, unfinished: bool) {
        self.renewing.cancel();
        let hold = *self.hold.lock().expect("never poisoned");
        let released = match hold {
            Hold::Gone => return,
            Hold::Unconfirmed => false,
            Hold::Held => {
                let release = ReleaseRequest {
                    run_id: self.run_id.clone(),
                    lease: self.lease,
                    unfinished,
                    retire: false,
                };
                self.port.release(release).await.is_ok()
            }
        };
        if !released {
            let mut kept = self.kept.lock().expect("never poisoned");
            kept.insert(self.run_id.clone(), self.lease);
        }
    }
}

async fn acquire(executor: &Executor, run_id: &Id) -> Result<Option<u64>, ExecutorError> {
    let options = &executor.options;
    let ttl_ms = options.lease_ttl_ms;
    let own = {
        let leases = executor.leases.lock().expect("never poisoned");
        leases.get(run_id).copied()
    };
    if let Some(lease) = own {
        let renew = RenewRequest {
            run_id: run_id.clone(),
            lease,
            ttl_ms,
        };
        // Kept while the store cannot say, forgotten once it has.
        let renewed = options.lease.renew(renew).await?;
        let mut leases = executor.leases.lock().expect("never poisoned");
        leases.remove(run_id);
        if matches!(renewed, RenewResult::Renewed { .. }) {
            return Ok(Some(lease));
        }
    }
    let acquire = AcquireRequest {
        run_id: run_id.clone(),
        executor_id: options.executor_id.clone(),
        ttl_ms,
    };
    Ok(match options.lease.acquire(acquire).await? {
        AcquireResult::Acquired { lease, .. } => Some(lease),
        AcquireResult::Held { .. } | AcquireResult::Retired { .. } => None,
    })
}
