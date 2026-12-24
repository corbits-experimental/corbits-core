//! A run's state, a pure projection of its log (§6).

mod id_set;
mod keyed;
mod reduce;
mod shared;
pub mod views;

pub use id_set::IdSet;
pub use keyed::{Iter, Keyed, Keys, Values};
pub(crate) use reduce::add_usage;
pub use reduce::{fold, reduce};
pub use shared::Shared;
pub use views::{
    CancelRequested, ChildView, ConversationEntry, GateView, LastUsage, ModuleState, ModuleStates,
    ReceivedSignal, RunState, RunStatus, SidecarStatus, SidecarView, SignalsView, StatusView,
    StepPhase, StepView, TimerView, UnknownView, UsageView, ViewName,
};

#[cfg(test)]
pub(crate) mod tests;
