//! What a node decides (§3, §4): each a pure function of the facts its
//! driver read, so every node decides alike.

pub mod accept;
pub mod door;
pub mod drive;
pub mod duties;
pub mod erase;
pub mod erasure;
pub mod fork;
mod kept;
pub mod operations;
pub mod start;
pub mod unserved;

pub use drive::{Look, Node, NodeError, Removal, Served};
pub use start::StartResult;

/// How the lease answered a node that asked for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeaseAnswer {
    /// Another holds it.
    Busy,
    /// The run was deleted, and its id is never leased again.
    Retired,
    /// The node holds it, under this number.
    Held(u64),
}
