//! What a test of an agent or a director is written with: a model that says
//! what it is told to, a clock that moves with tokio's, and a run of a
//! director alone, with no store, port or runtime. [`crash`] kills a process
//! at any place, and [`check_stores`] asks stores of yours what a runtime
//! asks of them.

mod crash;
mod model;
mod run;
mod stores;

use std::sync::Arc;

use crate::event::IsoTime;
use crate::time::{instant_ms, iso_ms, Clock};

pub use crash::{crash, DiesAt};
pub use model::{call_tool, say, Reply, Scripted, ScriptedBy};
pub use run::{AtStep, NamesCall, NamesTool, TestRun};
pub use stores::check_stores;

/// A clock that starts at `start` and moves with tokio's: under
/// `#[tokio::test(start_paused = true)]` a day's wait passes at once.
///
/// # Panics
///
/// When `start` is no time, `2026-03-02T09:00:00Z`.
pub fn tokio_clock(start: &str) -> Clock {
    let start = IsoTime::new(start).expect("a time");
    let start = instant_ms(&start).expect("a day of the calendar");
    let begun = tokio::time::Instant::now();
    Arc::new(move || {
        let passed = i64::try_from(begun.elapsed().as_millis()).unwrap_or(i64::MAX);
        iso_ms(start.saturating_add(passed))
    })
}
