//! A run's state, a pure projection of its log (§6).

mod reduce;
pub mod views;

pub use reduce::{fold, reduce};
pub use views::{ChildView, GateView, RunState, RunStatus, StepPhase, VIEW_NAMES};
