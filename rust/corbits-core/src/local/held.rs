//! The directors a runtime holds, more of them as runs are started.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::director::{Director, Resolver};
use crate::event::Id;
use crate::locks::lock;
use crate::served::{BuildError, Served};
use crate::serving;

pub(super) struct Held {
    pub directors: Arc<serving::Held>,
    /// The very value each unfinished run was started of here. Another of the
    /// same ref and hash may hold another customer's data in its tools.
    started: Mutex<HashMap<Id, Arc<dyn Director>>>,
}

impl Drop for Held {
    /// Whoever started a run may hold its director for longer.
    fn drop(&mut self) {
        let started = std::mem::take(&mut *lock(&self.started));
        for director in started.values() {
            director.forget_runs();
        }
    }
}

impl Held {
    /// Those a builder was given, once each can be served.
    pub fn of(served: &Served) -> Result<Self, BuildError> {
        Ok(Self {
            directors: Arc::new(serving::Held::of(served)?),
            started: Mutex::default(),
        })
    }

    /// Has a run about to start decided by this very value, unless one of
    /// its id was already: that run is under way, or starting.
    pub fn starts(&self, run_id: &Id, director: &Arc<dyn Director>) {
        let mut started = lock(&self.started);
        (started.entry(run_id.clone())).or_insert_with(|| director.clone());
    }

    /// The run did start of this value, whoever else tried to start it.
    pub fn began(&self, run_id: &Id, director: Arc<dyn Director>) {
        lock(&self.started).insert(run_id.clone(), director);
    }

    /// The run did not start of this value.
    pub fn did_not_start(&self, run_id: &Id, director: &Arc<dyn Director>) {
        let mut started = lock(&self.started);
        if started
            .get(run_id)
            .is_some_and(|held| Arc::ptr_eq(held, director))
        {
            started.remove(run_id);
        }
    }

    /// Has the runs started here of the directors that are `gone` decided by
    /// what is held.
    pub fn unpin(&self, gone: &dyn Fn(&dyn Director) -> bool) {
        lock(&self.started).retain(|_, held| !gone(&**held));
    }

    /// The run ended, or is gone.
    pub fn forget(&self, run_id: &Id) {
        lock(&self.started).remove(run_id);
    }

    #[cfg(test)]
    pub fn started(&self) -> usize {
        lock(&self.started).len()
    }
}

impl Resolver for Held {
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
        self.directors.resolve(reference, hash)
    }

    fn resolve_run(
        &self,
        run_id: &Id,
        reference: &str,
        hash: Option<&str>,
    ) -> Option<Arc<dyn Director>> {
        let started = lock(&self.started).get(run_id).cloned();
        let same = |held: &Arc<dyn Director>| {
            held.director_ref() == reference && hash.is_none_or(|hash| held.hash() == hash)
        };
        started
            .filter(same)
            .or_else(|| self.resolve(reference, hash))
    }

    fn holds(&self, reference: &str) -> bool {
        self.directors.holds(reference)
    }
}
