//! What a node keeps of the runs it looks at, up to a number of runs, so
//! the next look reads only what was appended since.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::event::Id;

/// How many runs are kept. Past it the one longest unread is dropped, and
/// its log read whole again when next looked at.
const KEPT_RUNS: usize = 1_000;

pub(super) struct Kept<T>(Mutex<Runs<T>>);

struct Runs<T> {
    held: HashMap<Id, (u64, Arc<T>)>,
    /// Counts the looks, so the least recent is known.
    looks: u64,
    /// Counts the times a run was forgotten, so what was read before one is
    /// not kept after it.
    forgets: u64,
}

impl<T> Default for Kept<T> {
    fn default() -> Self {
        Self(Mutex::new(Runs {
            held: HashMap::new(),
            looks: 0,
            forgets: 0,
        }))
    }
}

impl<T> Kept<T> {
    fn runs(&self) -> MutexGuard<'_, Runs<T>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn get(&self, run_id: &Id) -> Option<Arc<T>> {
        let mut runs = self.runs();
        runs.looks += 1;
        let looks = runs.looks;
        let (seen, kept) = runs.held.get_mut(run_id)?;
        *seen = looks;
        Some(kept.clone())
    }

    /// Where a read begins, for [`put`](Self::put) to be told of.
    pub fn begin(&self) -> u64 {
        self.runs().forgets
    }

    /// Keeps what a read that began at `begun` made, unless a run was
    /// forgotten since: it may hold content that was taken away.
    pub fn put(&self, run_id: &Id, kept: Arc<T>, begun: u64) {
        let mut runs = self.runs();
        if runs.forgets != begun {
            return;
        }
        runs.looks += 1;
        let looks = runs.looks;
        runs.held.insert(run_id.clone(), (looks, kept));
        if runs.held.len() > KEPT_RUNS {
            let oldest = runs.held.iter().min_by_key(|(_, (seen, _))| *seen);
            if let Some(oldest) = oldest.map(|(run_id, _)| run_id.clone()) {
                runs.held.remove(&oldest);
            }
        }
    }

    /// Drops a run that ended: few look at it again. Unlike
    /// [`forget`](Self::forget) it hides nothing, so a read under way of
    /// another run is kept.
    pub fn drop_ended(&self, run_id: &Id) {
        self.runs().held.remove(run_id);
    }

    pub fn forget(&self, run_id: &Id) {
        let mut runs = self.runs();
        runs.forgets += 1;
        runs.held.remove(run_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_run_longest_unread_is_dropped() {
        let kept = Kept::default();
        let id = |n: usize| Id::new(format!("run-{n}")).unwrap();
        for n in 0..KEPT_RUNS {
            kept.put(&id(n), Arc::new(n), kept.begin());
        }
        assert_eq!(kept.get(&id(0)).as_deref(), Some(&0));
        kept.put(&id(KEPT_RUNS), Arc::new(KEPT_RUNS), kept.begin());
        assert_eq!(kept.get(&id(1)), None);
        assert_eq!(kept.get(&id(0)).as_deref(), Some(&0));
        kept.forget(&id(0));
        assert_eq!(kept.get(&id(0)), None);
    }

    #[test]
    fn to_drop_a_run_that_ended_keeps_what_is_being_read() {
        let kept = Kept::default();
        let (ended, read) = (Id::new("ended").unwrap(), Id::new("read").unwrap());
        kept.put(&ended, Arc::new(1), kept.begin());
        let begun = kept.begin();
        kept.drop_ended(&ended);
        kept.put(&read, Arc::new(2), begun);
        assert_eq!(kept.get(&ended), None);
        assert_eq!(kept.get(&read).as_deref(), Some(&2));
    }
}
