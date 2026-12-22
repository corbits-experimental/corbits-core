//! In-memory log store, lease and inbox, for tests and a node in one
//! process. Each takes its clock, so a test moves time itself.

mod inbox;
mod lease;
mod log;

pub use inbox::MemoryInbox;
pub use lease::MemoryLease;
pub use log::MemoryLogStore;

use std::time::Duration;

use crate::time::{instant_ms, Clock};

fn now_ms(clock: &Clock) -> i64 {
    instant_ms(&clock())
}

/// A count of the ports as an index; one past `usize` is past any log.
fn index(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}

/// Sleeps `ms`, or without end when nothing is due.
async fn until_due(ms: Option<i64>) {
    match ms {
        Some(ms) => tokio::time::sleep(Duration::from_millis(ms.max(0).unsigned_abs())).await,
        None => std::future::pending().await,
    }
}
