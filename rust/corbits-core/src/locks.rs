//! How this crate takes a lock.

use std::sync::{Mutex, MutexGuard, PoisonError};

/// Whoever panicked while holding it: what is locked in this crate is whole
/// at every moment, so no panic leaves a half of it behind.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
