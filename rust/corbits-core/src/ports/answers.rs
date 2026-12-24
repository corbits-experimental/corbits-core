//! What each store answers. The Rust types say it as Rust does; their JSON,
//! `{ ok: true, .. }` or `{ ok: false, .. }`, is what the binding sends.

use serde::{Deserialize, Serialize};

use crate::event::{IsoTime, Name};
use crate::in_words::debug_in_words;

/// What became of an append.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "WireAnswer", into = "WireAnswer")]
pub enum AppendResult {
    /// The events are in the log.
    Ok {
        /// The log's head now.
        head: u64,
        /// The node still owes the run a duty the events ask for, such as
        /// starting a child: whoever appended them asks the node to settle.
        owed: bool,
    },
    /// Nothing was written.
    Err(AppendError),
}

impl AppendResult {
    /// The log's head after the append, or why nothing was written, for `?`.
    pub fn into_result(self) -> Result<u64, AppendError> {
        match self {
            Self::Ok { head, .. } => Ok(head),
            Self::Err(error) => Err(error),
        }
    }
}

/// Why a log store wrote nothing of an append.
#[derive(Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum AppendError {
    /// A later lease has appended to the run.
    #[error("a later lease has appended to the run")]
    LeaseLost,
    /// The log's head is not the one the append expected.
    #[error("the log's head is not the one the append expected")]
    SequenceConflict,
    /// An event has the id of one the log holds, or of another of its own.
    #[error("an event's id is taken")]
    DuplicateEvent,
    /// An event claims a link of its own in a log its store seals.
    #[error("an event claims a link of its own")]
    ChainBroken,
    /// The run was erased whole, and takes nothing more.
    #[error("the run was erased whole and takes nothing more")]
    RunErased,
    /// The event at `index` is over the size an event may be, as stored.
    #[error("event {index} of the append is over the size an event may be")]
    TooLarge {
        /// Which of the append's events, from 0.
        index: u64,
    },
}

debug_in_words!(AppendError);

/// What became of asking for a run's lease.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "WireAnswer", into = "WireAnswer")]
pub enum AcquireResult {
    /// The caller holds the run.
    Acquired {
        /// The lease's number, above every one the run had before.
        lease: u64,
        /// When the lease runs out unless it is renewed.
        expires_at: IsoTime,
    },
    /// Another executor holds the run.
    Held {
        /// Who holds it.
        held_by: Name,
    },
    /// The run was deleted, and its id is never leased again.
    Retired,
}

/// What became of renewing a lease.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "WireAnswer", into = "WireAnswer")]
pub enum RenewResult {
    /// The caller holds the run still.
    Renewed {
        /// When the lease now runs out.
        expires_at: IsoTime,
    },
    /// The lease ran out, was given back, or another was taken since.
    Lost,
}

/// What became of giving a lease back. Given back again, a run's last lease
/// is answered as it was the first time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "WireAnswer", into = "WireAnswer")]
pub enum ReleaseResult {
    /// The caller holds the run no longer.
    Released,
    /// The lease is not the run's last: another was taken since.
    Lost,
}

/// Every answer as JSON: `ok`, and the keys that go with it.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireAnswer {
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    head: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lease: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<IsoTime>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    held_by: Option<Name>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retired: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<WireError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    index: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum WireError {
    LeaseLost,
    SequenceConflict,
    DuplicateEvent,
    ChainBroken,
    RunErased,
    TooLarge,
}

impl WireAnswer {
    fn ok() -> Self {
        Self {
            ok: true,
            ..Self::default()
        }
    }

    fn refused(error: WireError) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }

    /// Whether it is `{ ok: false, error: "LeaseLost" }`.
    fn lost(&self) -> bool {
        !self.ok && self.error == Some(WireError::LeaseLost)
    }
}

impl From<AppendError> for WireAnswer {
    fn from(error: AppendError) -> Self {
        Self::refused(match error {
            AppendError::LeaseLost => WireError::LeaseLost,
            AppendError::SequenceConflict => WireError::SequenceConflict,
            AppendError::DuplicateEvent => WireError::DuplicateEvent,
            AppendError::ChainBroken => WireError::ChainBroken,
            AppendError::RunErased => WireError::RunErased,
            AppendError::TooLarge { index } => {
                return Self {
                    index: Some(index),
                    ..Self::refused(WireError::TooLarge)
                }
            }
        })
    }
}

impl WireError {
    /// The error it names: only `TooLarge` carries an index, and must.
    fn read(self, index: Option<u64>) -> Option<AppendError> {
        Some(match self {
            Self::LeaseLost => AppendError::LeaseLost,
            Self::SequenceConflict => AppendError::SequenceConflict,
            Self::DuplicateEvent => AppendError::DuplicateEvent,
            Self::ChainBroken => AppendError::ChainBroken,
            Self::RunErased => AppendError::RunErased,
            Self::TooLarge => AppendError::TooLarge { index: index? },
        })
    }
}

impl From<AppendResult> for WireAnswer {
    fn from(result: AppendResult) -> Self {
        match result {
            AppendResult::Ok { head, owed } => Self {
                head: Some(head),
                owed: owed.then_some(true),
                ..Self::ok()
            },
            AppendResult::Err(error) => error.into(),
        }
    }
}

impl TryFrom<WireAnswer> for AppendResult {
    type Error = &'static str;

    fn try_from(wire: WireAnswer) -> Result<Self, Self::Error> {
        let error = wire.error.map(|error| error.read(wire.index));
        match (wire.ok, wire.head, error) {
            (true, Some(head), None) => Ok(Self::Ok {
                head,
                owed: wire.owed == Some(true),
            }),
            (false, None, Some(Some(error))) => Ok(Self::Err(error)),
            _ => Err("an append's answer is { ok: true, head } or { ok: false, error }"),
        }
    }
}

impl From<AcquireResult> for WireAnswer {
    fn from(result: AcquireResult) -> Self {
        match result {
            AcquireResult::Acquired { lease, expires_at } => Self {
                lease: Some(lease),
                expires_at: Some(expires_at),
                ..Self::ok()
            },
            AcquireResult::Held { held_by } => Self {
                held_by: Some(held_by),
                ..Self::default()
            },
            AcquireResult::Retired => Self {
                retired: Some(true),
                ..Self::default()
            },
        }
    }
}

impl TryFrom<WireAnswer> for AcquireResult {
    type Error = &'static str;

    fn try_from(wire: WireAnswer) -> Result<Self, Self::Error> {
        match wire {
            WireAnswer {
                ok: true,
                lease: Some(lease),
                expires_at: Some(expires_at),
                ..
            } => Ok(Self::Acquired { lease, expires_at }),
            WireAnswer {
                ok: false,
                held_by: Some(held_by),
                ..
            } => Ok(Self::Held { held_by }),
            WireAnswer {
                ok: false,
                retired: Some(true),
                ..
            } => Ok(Self::Retired),
            _ => Err("an acquire's answer is { ok: true, lease, expiresAt }, { ok: false, heldBy } or { ok: false, retired: true }"),
        }
    }
}

impl From<RenewResult> for WireAnswer {
    fn from(result: RenewResult) -> Self {
        match result {
            RenewResult::Renewed { expires_at } => Self {
                expires_at: Some(expires_at),
                ..Self::ok()
            },
            RenewResult::Lost => Self::refused(WireError::LeaseLost),
        }
    }
}

impl TryFrom<WireAnswer> for RenewResult {
    type Error = &'static str;

    fn try_from(wire: WireAnswer) -> Result<Self, Self::Error> {
        if wire.lost() {
            return Ok(Self::Lost);
        }
        match wire.expires_at.filter(|_| wire.ok) {
            Some(expires_at) => Ok(Self::Renewed { expires_at }),
            None => Err(
                "a renewal's answer is { ok: true, expiresAt } or { ok: false, error: \"LeaseLost\" }",
            ),
        }
    }
}

impl From<ReleaseResult> for WireAnswer {
    fn from(result: ReleaseResult) -> Self {
        match result {
            ReleaseResult::Released => Self::ok(),
            ReleaseResult::Lost => Self::refused(WireError::LeaseLost),
        }
    }
}

impl TryFrom<WireAnswer> for ReleaseResult {
    type Error = &'static str;

    fn try_from(wire: WireAnswer) -> Result<Self, Self::Error> {
        match wire {
            wire if wire.lost() => Ok(Self::Lost),
            WireAnswer { ok: true, .. } => Ok(Self::Released),
            _ => Err("a release's answer is { ok: true } or { ok: false, error: \"LeaseLost\" }"),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Debug;

    use serde::de::DeserializeOwned;
    use serde_json::{json, Value};

    use super::*;

    fn travels<T: Serialize + DeserializeOwned + PartialEq + Debug>(answer: &T, wire: &Value) {
        assert_eq!(serde_json::to_value(answer).unwrap(), *wire);
        let read: T = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(read, *answer);
    }

    #[test]
    fn each_answer_travels_as_the_binding_spells_it() {
        let expires_at = IsoTime::new("2026-01-01T00:00:00.000Z").unwrap();
        travels(
            &AcquireResult::Acquired {
                lease: 3,
                expires_at: expires_at.clone(),
            },
            &json!({ "ok": true, "lease": 3, "expiresAt": "2026-01-01T00:00:00.000Z" }),
        );
        let held_by = Name::new("a").unwrap();
        travels(
            &AcquireResult::Held { held_by },
            &json!({ "ok": false, "heldBy": "a" }),
        );
        travels(
            &AcquireResult::Retired,
            &json!({ "ok": false, "retired": true }),
        );
        travels(
            &RenewResult::Renewed { expires_at },
            &json!({ "ok": true, "expiresAt": "2026-01-01T00:00:00.000Z" }),
        );
        let lost = json!({ "ok": false, "error": "LeaseLost" });
        travels(&RenewResult::Lost, &lost);
        travels(&ReleaseResult::Lost, &lost);
        travels(&ReleaseResult::Released, &json!({ "ok": true }));
        travels(&AppendResult::Err(AppendError::LeaseLost), &lost);
        travels(
            &AppendResult::Ok {
                head: 2,
                owed: true,
            },
            &json!({ "ok": true, "head": 2, "owed": true }),
        );
        travels(
            &AppendResult::Err(AppendError::TooLarge { index: 1 }),
            &json!({ "ok": false, "error": "TooLarge", "index": 1 }),
        );
    }

    #[test]
    fn an_answer_of_another_shape_is_refused() {
        let other = json!({ "ok": false });
        assert!(serde_json::from_value::<AppendResult>(other.clone()).is_err());
        assert!(serde_json::from_value::<AcquireResult>(other.clone()).is_err());
        assert!(serde_json::from_value::<RenewResult>(other.clone()).is_err());
        assert!(serde_json::from_value::<ReleaseResult>(other).is_err());
        let unplaced = json!({ "ok": false, "error": "TooLarge" });
        assert!(serde_json::from_value::<AppendResult>(unplaced).is_err());
    }

    #[test]
    fn a_refused_append_is_an_error_to_a_question_mark() {
        let head = AppendResult::Ok {
            head: 2,
            owed: false,
        };
        assert_eq!(head.into_result(), Ok(2));
        let refused = AppendResult::Err(AppendError::RunErased);
        assert_eq!(refused.into_result(), Err(AppendError::RunErased));
    }
}
