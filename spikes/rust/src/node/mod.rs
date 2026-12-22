//! What a node decides (§3, §4): each a pure function of the facts its
//! driver read, so every node decides alike.

pub mod accept;
pub mod door;
pub mod drive;
pub mod duties;
pub mod erase;
pub mod fork;
pub mod operations;
pub mod start;
pub mod unserved;

use serde::{Deserialize, Serialize};

/// How the lease answered a node that asked for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeaseAnswer {
    Busy,
    Retired,
    Held(u64),
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum WireLease {
    Busy { busy: bool },
    Retired { retired: bool },
    Held { held: u64 },
}

impl<'de> Deserialize<'de> for LeaseAnswer {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match WireLease::deserialize(deserializer)? {
            WireLease::Busy { .. } => LeaseAnswer::Busy,
            WireLease::Retired { .. } => LeaseAnswer::Retired,
            WireLease::Held { held } => LeaseAnswer::Held(held),
        })
    }
}
