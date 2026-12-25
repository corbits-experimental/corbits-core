//! What an event carries beside its data: proofs, and values in blobs.

use serde::{Deserialize, Deserializer, Serialize};

use super::shapes;
use crate::event::text::{BlobName, MediaType, NonEmpty};
use crate::in_words::debug_in_words;

shapes! {
    /// A signature, and the key it is checked with.
    #[derive(Eq, Hash)]
    pub struct Proof {
        /// The public key, named by its algorithm: `ed25519-<base64>`.
        pub key: NonEmpty,
        /// What the key's algorithm produced over the statement signed.
        pub sig: NonEmpty,
    }
}

/// The most signatures an input carries.
pub const MAX_SIGS: usize = 8;

/// What a caller signed of a run or an input it sent, 1 to [`MAX_SIGS`]
/// signatures: a claim for a reader of the log to check, which the node
/// does not and a director is never handed.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Sigs(Vec<Proof>);

/// No signatures, or more than an input carries.
#[derive(Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("sigs must hold 1 to {MAX_SIGS} signatures, not {0}")]
pub struct WrongSigCount(usize);

debug_in_words!(WrongSigCount);

impl Sigs {
    /// The signatures, or [`WrongSigCount`] when there are none or more
    /// than [`MAX_SIGS`].
    pub fn new(sigs: Vec<Proof>) -> Result<Self, WrongSigCount> {
        if (1..=MAX_SIGS).contains(&sigs.len()) {
            Ok(Self(sigs))
        } else {
            Err(WrongSigCount(sigs.len()))
        }
    }

    /// The signatures, in the order the caller gave them.
    pub fn as_slice(&self) -> &[Proof] {
        &self.0
    }

    /// Each signature, in the order the caller gave them.
    pub fn iter(&self) -> std::slice::Iter<'_, Proof> {
        self.0.iter()
    }
}

impl TryFrom<Vec<Proof>> for Sigs {
    type Error = WrongSigCount;
    fn try_from(sigs: Vec<Proof>) -> Result<Self, WrongSigCount> {
        Self::new(sigs)
    }
}

impl<'a> IntoIterator for &'a Sigs {
    type Item = &'a Proof;
    type IntoIter = std::slice::Iter<'a, Proof>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

impl<'de> Deserialize<'de> for Sigs {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(Vec::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

shapes! {
    /// A value of an event that is in the run's blobs, and where in `data` it
    /// belongs.
    #[derive(Eq, Hash)]
    #[non_exhaustive]
    pub struct BlobEntry => new {
        /// The value's JSON Pointer within the event's `data`.
        pub path: String,
        /// The blob that holds the value.
        pub blob: BlobName,
        /// The bytes of the value's canonical JSON, or of the bytes themselves.
        pub size: u64,
        /// Present for bytes a payload names by descriptor; absent for a
        /// spilled value.
        opt media_type: MediaType,
    }
}

/// The `blobs` of an event: the values that left it, at least one, since an
/// event none left has no such key.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Blobs(Vec<BlobEntry>);

/// An empty list where the format wants the key left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("must hold at least one entry")]
pub struct NoEntries;

impl Blobs {
    /// The entries, or [`NoEntries`] when there are none.
    pub fn new(entries: Vec<BlobEntry>) -> Result<Self, NoEntries> {
        if entries.is_empty() {
            Err(NoEntries)
        } else {
            Ok(Self(entries))
        }
    }

    /// The entries, in the order the event lists them.
    pub fn as_slice(&self) -> &[BlobEntry] {
        &self.0
    }

    /// Each entry, in the order the event lists them.
    pub fn iter(&self) -> std::slice::Iter<'_, BlobEntry> {
        self.0.iter()
    }
}

impl TryFrom<Vec<BlobEntry>> for Blobs {
    type Error = NoEntries;
    fn try_from(entries: Vec<BlobEntry>) -> Result<Self, NoEntries> {
        Self::new(entries)
    }
}

impl<'a> IntoIterator for &'a Blobs {
    type Item = &'a BlobEntry;
    type IntoIter = std::slice::Iter<'a, BlobEntry>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

impl<'de> Deserialize<'de> for Blobs {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(Vec::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sigs_are_made_and_read() {
        let text = |text: &str| NonEmpty::new(text).unwrap();
        let proof = Proof {
            key: text("k"),
            sig: text("s"),
        };
        let sigs = Sigs::new(vec![proof.clone(); MAX_SIGS]).unwrap();
        assert!((&sigs).into_iter().all(|sig| *sig == proof));
        assert!(Sigs::new(vec![]).is_err());
        assert!(Sigs::new(vec![proof; MAX_SIGS + 1]).is_err());
    }
}
