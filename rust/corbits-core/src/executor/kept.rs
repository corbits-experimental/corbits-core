//! What an executor keeps in memory between runs. All of it is a cache: a
//! state is folded again from its log and an envelope sealed again, so what
//! was used longest ago makes room for the rest.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use crate::event::Id;
use crate::locks::lock;
use crate::modules::Module;
use crate::recent::Recent;
use crate::state::RunState;

/// A sealed envelope and the run that sealed it.
pub(super) struct Sealed {
    pub run_id: Id,
    pub envelope: String,
}

/// Sealed envelopes by hash.
pub(super) type Envelopes = Arc<Mutex<Recent<String, Sealed>>>;

/// A run's state as it was left, and the modules it was folded with.
#[derive(Clone, Default)]
pub(super) struct Kept {
    pub state: Arc<RunState>,
    pub modules: Vec<Arc<dyn Module>>,
}

struct Held {
    kept: Recent<Id, Kept>,
    /// The runs being driven, each by the number of its drive.
    driven: HashMap<Id, u64>,
    drives: u64,
}

/// The state each run was left in, so the next `run` reads what is new.
pub(super) struct States(Mutex<Held>);

impl States {
    pub fn new(most: usize) -> Self {
        Self(Mutex::new(Held {
            kept: Recent::new(most),
            driven: HashMap::new(),
            drives: 0,
        }))
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        // A state half kept is one folded again, whoever panicked.
        lock(&self.0)
    }

    pub fn get(&self, run_id: &Id) -> Kept {
        self.held().kept.get(run_id).cloned().unwrap_or_default()
    }

    /// Drops what is kept of a run, and what a drive under way would leave.
    pub fn forget(&self, run_id: &Id) {
        let mut held = self.held();
        held.kept.remove(run_id);
        held.driven.remove(run_id);
    }

    pub fn drive(&self, run_id: &Id) -> Driving<'_> {
        let mut held = self.held();
        held.drives += 1;
        let drive = held.drives;
        held.driven.insert(run_id.clone(), drive);
        Driving {
            states: self,
            run_id: run_id.clone(),
            drive,
        }
    }
}

/// One drive of a run, which may leave its state behind.
pub(super) struct Driving<'a> {
    states: &'a States,
    run_id: Id,
    drive: u64,
}

impl Driving<'_> {
    /// Keeps the state the run was left in, or nothing of the run. One
    /// forgotten meanwhile stays forgotten.
    pub fn leave(self, kept: Option<Kept>) {
        let mut held = self.states.held();
        match kept {
            Some(kept) if held.driven.get(&self.run_id) == Some(&self.drive) => {
                held.kept.insert(self.run_id.clone(), kept);
            }
            _ => held.kept.remove(&self.run_id),
        }
    }
}

impl Drop for Driving<'_> {
    fn drop(&mut self) {
        let mut held = self.states.held();
        if held.driven.get(&self.run_id) == Some(&self.drive) {
            held.driven.remove(&self.run_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_forgotten_while_it_is_driven_leaves_nothing() {
        let states = States::new(2);
        let run_id = Id::new("run-1").unwrap();
        let left = |head| {
            let state = RunState {
                head,
                ..RunState::default()
            };
            Some(Kept {
                state: Arc::new(state),
                modules: Vec::new(),
            })
        };
        states.drive(&run_id).leave(left(3));
        assert_eq!(states.get(&run_id).state.head, 3);
        let driving = states.drive(&run_id);
        states.forget(&run_id);
        driving.leave(left(4));
        assert_eq!(states.get(&run_id).state.head, 0);
        assert!(states.held().driven.is_empty());
    }
}
