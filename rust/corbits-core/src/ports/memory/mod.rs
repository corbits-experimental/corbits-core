//! In-memory log store, lease and inbox, for tests and a node in one
//! process. What they hold is gone with them: share each through an
//! [`Arc`](std::sync::Arc).
//!
//! The lease and the inbox read the time from the clock they are given,
//! when a lease runs out or an input falls due. They wait on the tokio
//! runtime's timer, so a test that moves the clock while something waits
//! moves tokio's time too (`tokio::time::pause` and `advance`).

mod inbox;
mod lease;
mod log;

pub use inbox::MemoryInbox;
pub use lease::MemoryLease;
pub use log::MemoryLogStore;

use std::num::NonZeroU64;
use std::time::Duration;

use tokio::time::Instant;

use crate::time::{instant_ms, Clock};

/// The clock's time; one that names no instant is as 1970 begins, when
/// nothing timed is due.
fn now_ms(clock: &Clock) -> i64 {
    instant_ms(&clock()).unwrap_or(0)
}

/// A count of the ports as an index; one past `usize` is past any log.
fn index(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}

/// The runtime's instant `ms` from now, or `None` for one too far off to
/// ever come.
fn instant_in(ms: u64) -> Option<Instant> {
    Instant::now().checked_add(Duration::from_millis(ms))
}

/// Sleeps until `at`, or without end when there is no such time.
async fn until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// The longest prefix of `items` that comes to at most `max_bytes`, and
/// never less than the first item, so a reader with a bounded buffer always
/// makes progress.
fn within_bytes<T>(
    items: impl Iterator<Item = T>,
    max_bytes: Option<NonZeroU64>,
    bytes: impl Fn(&T) -> usize,
) -> impl Iterator<Item = T> {
    let mut total = 0;
    items.enumerate().map_while(move |(i, item)| {
        if let Some(max) = max_bytes {
            total += bytes(&item) as u64;
            if i > 0 && total > max.get() {
                return None;
            }
        }
        Some(item)
    })
}
