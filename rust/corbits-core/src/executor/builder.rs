//! How an executor is put together.

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use super::{Executor, ExecutorOptions, Ids};
use crate::director::Resolver;
#[cfg(feature = "http")]
use crate::event::Id;
use crate::event::Name;
#[cfg(feature = "http")]
use crate::heard::{OnEvent, ToldLog};
use crate::ports::stores::ExecutorStores;
use crate::served::{serves, BuildError, Served};
use crate::time::Clock;

/// An [`Executor`] in the making: see [`Executor::builder`].
#[must_use]
pub struct ExecutorBuilder {
    options: ExecutorOptions,
    /// That of the stores.
    clock: Option<Clock>,
    pub(crate) served: Served,
}

impl fmt::Debug for ExecutorBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ExecutorBuilder").finish_non_exhaustive()
    }
}

serves!(ExecutorBuilder);

impl Executor {
    /// An executor of the runs in `stores`, which know it by `name`: no
    /// other executor of theirs may have it.
    pub fn builder(name: Name, stores: impl Into<ExecutorStores>) -> ExecutorBuilder {
        let stores = stores.into();
        ExecutorBuilder {
            clock: stores.clock,
            options: ExecutorOptions {
                blobs: stores.blobs,
                ..ExecutorOptions::new(name, stores.log, stores.lease, stores.inbox)
            },
            served: Served::default(),
        }
    }
}

impl ExecutorBuilder {
    /// How long a lease holds without a renewal, not 30 s.
    pub fn lease_ttl(mut self, ttl: Duration) -> Self {
        self.options.lease_ttl = ttl;
        self
    }

    /// How long a run at rest waits for its next input before it is let go.
    pub fn linger(mut self, linger: Duration) -> Self {
        self.options.linger = linger;
        self
    }

    /// Mints ids by `ids`, not at random.
    pub fn ids(mut self, ids: Ids) -> Self {
        self.options.ids = ids;
        self
    }

    /// Known by `name`, for a worker, whose hub names it after it is built.
    #[cfg(feature = "http")]
    pub(crate) fn named(mut self, name: Name) -> Self {
        self.options.executor_id = name;
        self
    }

    /// Tells of what it writes, for a worker: each event, and each run that
    /// fails or is parked for a person.
    #[cfg(feature = "http")]
    pub(crate) fn tells(
        mut self,
        on_event: Option<Arc<OnEvent>>,
        on_problem: impl Fn(&Id, &(dyn std::error::Error + 'static)) + Send + Sync + 'static,
    ) -> Self {
        self.options.log_store = Arc::new(ToldLog {
            log: self.options.log_store,
            on_event,
            on_problem,
        });
        self
    }

    /// The executor.
    ///
    /// # Errors
    ///
    /// When a run it takes could not be served: see [`BuildError`].
    pub fn build(self) -> Result<Executor, BuildError> {
        if self.served.current.is_empty() {
            return Err(BuildError::NoDirector);
        }
        let directors = self.served.directors()?;
        self.over(Arc::new(directors))
    }

    /// The executor, over directors that were checked.
    pub(crate) fn over(self, directors: Arc<dyn Resolver>) -> Result<Executor, BuildError> {
        let Self {
            mut options,
            clock,
            served,
        } = self;
        let clock = served.clock(clock.as_ref())?;
        served.give(&mut options, directors, clock);
        Ok(Executor::new(options))
    }
}
