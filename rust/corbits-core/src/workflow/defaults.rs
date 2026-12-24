//! How often a step is tried when its function does not say. The record holds
//! it, and no engine adds to that.

use super::format::{Record, Retry};

impl Record {
    /// A repeat does no harm: one whose process died is made again, unless
    /// it `is_said` how often it is tried.
    pub fn make_idempotent(&mut self, is_said: bool) {
        self.idempotent = true;
        if !is_said {
            self.retry.get_or_insert_with(Retry::of_interrupted);
        }
    }

    /// It takes an effect back, so it may be made twice, whatever its author
    /// says of it.
    pub fn make_undo(&mut self, is_said: bool) {
        self.idempotent = true;
        // Its record says how often in any case.
        let unsaid = if is_said {
            Retry::never
        } else {
            Retry::of_undo
        };
        self.retry.get_or_insert_with(unsaid);
    }
}

impl Retry {
    /// What a repeat of does no harm is made again when its process died.
    pub fn of_interrupted() -> Self {
        Self {
            only: Some(vec!["interrupted".into()]),
            ..Self::usual()
        }
    }

    pub fn usual() -> Self {
        Self {
            attempts: 3,
            backoff_ms: 1000,
            max_backoff_ms: None,
            only: None,
            unless: None,
        }
    }

    fn never() -> Self {
        Self {
            attempts: 1,
            backoff_ms: 0,
            ..Self::usual()
        }
    }

    /// Nobody else takes the effect back, so it is tried for some while.
    fn of_undo() -> Self {
        Self {
            attempts: 10,
            ..Self::usual()
        }
    }
}
