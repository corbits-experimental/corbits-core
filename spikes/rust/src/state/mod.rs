//! A run's state, a pure projection of its log (§6).

mod reduce;
pub mod views;

pub use reduce::{fold, reduce};
pub use views::{RunState, RunStatus, StepPhase};
