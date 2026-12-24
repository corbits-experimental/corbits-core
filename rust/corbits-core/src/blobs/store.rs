//! A run's blobs (§3.7): bytes under the hash of 16 random bytes and them,
//! so a name says nothing of content that is gone.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::event::{Failure, Id};
use crate::hex;
use crate::ports::{PortCall, PortError};
use crate::sha256::sha256;

/// The random bytes a blob's stored form opens with.
pub const SALT_BYTES: usize = 16;

/// The most content one blob holds unless its node is told otherwise.
pub const MAX_BLOB_BYTES: u64 = 64 * 1024 * 1024;

/// A blob's name: what its stored bytes hash to.
pub fn blob_name(stored: &[u8]) -> String {
    format!("sha256-{}", hex::encode(&sha256(stored)))
}

/// `N` bytes no one can guess.
///
/// # Panics
///
/// When the system has no random source, where no id or salt is safe.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    aws_lc_rs::rand::fill(&mut bytes).expect("the system's random source answers");
    bytes
}

/// How a store refuses what comes for a run it closed: it was erased whole
/// or deleted, and takes nothing more.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("run {0} is closed: it was erased or deleted, and takes nothing more")]
pub struct RunClosed(
    /// The id of the run.
    pub String,
);

impl RunClosed {
    /// The refusal as a [`Failure`], its code `run-closed`.
    pub fn failure(&self) -> Failure {
        Failure::new("run-closed", self.to_string())
    }
}

/// Why a put kept nothing.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum PutError {
    /// The bytes were not the size the put stated.
    #[error("a blob put sent {0} bytes, not the size it stated")]
    Size(u64),
    /// The bytes were more than one blob may hold.
    #[error("a blob holds at most {max} bytes")]
    TooLarge {
        /// The most content the store takes.
        max: u64,
    },
    /// The run was erased whole or deleted, so no retry is taken either.
    #[error(transparent)]
    Closed(#[from] RunClosed),
    /// The store could not answer.
    #[error(transparent)]
    Port(#[from] PortError),
}

/// A blob's name, and how many bytes of content it holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutResult {
    /// `sha256-` and the hex SHA-256 of the blob's stored form, new for every
    /// put, even of the same content.
    pub blob: String,
    /// The content's bytes as the store counted them, its salt not among
    /// them.
    pub size: u64,
}

/// Part of a blob's content.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ByteRange {
    /// The first byte, counted from 0 in the content: the salt is not
    /// counted.
    pub offset: u64,
    /// How many bytes from there. Past the content's end there are none, and
    /// a range that runs over it is cut.
    pub length: u64,
}

/// The part of `size` bytes a range asks for, cut to them: a range past the
/// end answers none.
pub fn served_range(size: u64, range: Option<ByteRange>) -> ByteRange {
    let Some(range) = range else {
        return ByteRange {
            offset: 0,
            length: size,
        };
    };
    let offset = range.offset.min(size);
    ByteRange {
        offset,
        length: range.length.min(size - offset),
    }
}

/// What of a blob a get asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlobPart {
    /// Its content, whole.
    Content,
    /// Part of its content.
    Range(ByteRange),
    /// Its stored form, the salt first: what its name is the hash of.
    Stored,
}

/// A get's answer: the content's whole size, whatever part was asked for.
#[derive(Clone, PartialEq, Eq)]
pub struct BlobBody {
    /// The bytes of the whole content, without its salt.
    pub size: u64,
    /// The part asked for. It opens with the salt when the stored form was.
    pub bytes: Vec<u8>,
}

/// Counts only: what a blob holds is never printed.
impl fmt::Debug for BlobBody {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BlobBody")
            .field("size", &self.size)
            .field("bytes", &format_args!("<{} bytes>", self.bytes.len()))
            .finish()
    }
}

impl BlobBody {
    /// What a get answers of a blob's stored form.
    pub fn of(held: &[u8], part: BlobPart) -> Self {
        let content = held.get(SALT_BYTES..).unwrap_or_default();
        let size = content.len() as u64;
        let range = match part {
            BlobPart::Stored => {
                let bytes = held.to_vec();
                return Self { size, bytes };
            }
            BlobPart::Content => None,
            BlobPart::Range(range) => Some(range),
        };
        let ByteRange { offset, length } = served_range(size, range);
        let at = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
        let bytes = content[at(offset)..at(offset + length)].to_vec();
        Self { size, bytes }
    }
}

/// The blobs a delete takes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Deleting {
    /// Every blob the run holds now. The run stays open to new ones, as it
    /// does not after a [`close`](BlobStore::close).
    All,
    /// The blobs of these names.
    Only(Vec<String>),
    /// Every blob but those of these names.
    Except(Vec<String>),
}

/// Each run's blobs, by name (§3.7).
///
/// Any future may be dropped before it answers.
#[async_trait]
pub trait BlobStore: Send + Sync {
    /// Keeps `bytes` under a name of their own, refused when they are not
    /// the `size` stated. A run that was closed takes none.
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError>;
    /// What is asked of a blob, or `None` when the run does not hold it.
    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>>;
    /// The content size of each of `blobs`, `None` for one the run does not
    /// hold.
    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>>;
    /// Deletes blobs of the run. One it does not hold is no error.
    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()>;
    /// Deletes every blob of the run and takes no more for it.
    async fn close(&self, run_id: &Id) -> PortCall<()>;
}

/// A put as its bytes come: hashed whole once they end, and kept by
/// nothing until then.
pub struct BlobWriter {
    stored: Vec<u8>,
    expected: Option<u64>,
    max: u64,
}

/// Counts only: what a blob holds is never printed.
impl fmt::Debug for BlobWriter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BlobWriter")
            .field("stored", &format_args!("<{} bytes>", self.stored.len()))
            .field("expected", &self.expected)
            .field("max", &self.max)
            .finish()
    }
}

impl BlobWriter {
    /// A writer of new content, of `size` bytes when that is known.
    pub fn new(size: Option<u64>) -> Self {
        let salt: [u8; SALT_BYTES] = random_bytes();
        Self {
            stored: salt.to_vec(),
            ..Self::restoring(size)
        }
    }

    /// A writer of a blob's stored form, its salt among the bytes: `size`
    /// is still its content's.
    pub fn restoring(size: Option<u64>) -> Self {
        Self {
            stored: Vec::new(),
            expected: size,
            max: MAX_BLOB_BYTES,
        }
    }

    /// Takes at most `max` bytes of content, not [`MAX_BLOB_BYTES`].
    #[must_use]
    pub fn at_most(mut self, max: u64) -> Self {
        self.max = max;
        self
    }

    /// Takes more bytes.
    ///
    /// # Errors
    ///
    /// Once they are more than the size stated or the most a blob may hold.
    /// None of the bytes that ran over are kept.
    pub fn write(&mut self, bytes: &[u8]) -> Result<(), PutError> {
        let size = (self.stored.len() + bytes.len()).saturating_sub(SALT_BYTES) as u64;
        if size > self.max {
            return Err(PutError::TooLarge { max: self.max });
        }
        if self.expected.is_some_and(|expected| size > expected) {
            return Err(PutError::Size(size));
        }
        self.stored.extend(bytes);
        Ok(())
    }

    /// The name and stored form of the bytes written.
    ///
    /// # Errors
    ///
    /// [`PutError::Size`] when they are not the size stated, or, of a stored
    /// form, fewer than its salt.
    pub fn finish(self) -> Result<(PutResult, Vec<u8>), PutError> {
        let size = self.stored.len().checked_sub(SALT_BYTES);
        let size = size.map(|size| size as u64).ok_or(PutError::Size(0))?;
        if self.expected.is_some_and(|expected| expected != size) {
            return Err(PutError::Size(size));
        }
        let blob = blob_name(&self.stored);
        Ok((PutResult { blob, size }, self.stored))
    }
}

/// Each run's blobs in memory, gone when the process stops.
#[derive(Default)]
pub struct MemoryBlobs(Mutex<Runs>);

#[derive(Default)]
struct Runs {
    held: HashMap<Id, HashMap<String, Arc<Vec<u8>>>>,
    closed: HashSet<Id>,
}

impl Runs {
    fn open(&self, run_id: &Id) -> Result<(), RunClosed> {
        if self.closed.contains(run_id) {
            return Err(RunClosed(run_id.to_string()));
        }
        Ok(())
    }
}

/// Counts only: what a blob holds is never printed.
impl fmt::Debug for MemoryBlobs {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let runs = self.runs();
        f.debug_struct("MemoryBlobs")
            .field("runs", &runs.held.len())
            .field("closed", &runs.closed.len())
            .finish()
    }
}

impl MemoryBlobs {
    fn runs(&self) -> MutexGuard<'_, Runs> {
        self.0.lock().expect("no holder of the lock panics")
    }

    /// Keeps what a writer took, unless the run was closed as it came.
    ///
    /// # Errors
    ///
    /// [`PutError::Closed`] when it was, and otherwise as
    /// [`BlobWriter::finish`].
    pub fn commit(&self, run_id: &Id, writer: BlobWriter) -> Result<PutResult, PutError> {
        // Hashed before the lock is taken, which every run's blobs share.
        let finished = writer.finish();
        let mut runs = self.runs();
        runs.open(run_id)?;
        let (put, stored) = finished?;
        let run = runs.held.entry(run_id.clone()).or_default();
        run.entry(put.blob.clone())
            .or_insert_with(|| Arc::new(stored));
        Ok(put)
    }

    /// How many blobs the run holds.
    pub fn count(&self, run_id: &Id) -> usize {
        self.runs().held.get(run_id).map_or(0, HashMap::len)
    }
}

#[async_trait]
impl BlobStore for MemoryBlobs {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        self.runs().open(run_id)?;
        let mut writer = BlobWriter::new(size);
        writer.write(bytes)?;
        self.commit(run_id, writer)
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        // Copied once the lock is let go.
        let held = {
            let runs = self.runs();
            runs.held.get(run_id).and_then(|run| run.get(blob)).cloned()
        };
        Ok(held.map(|held| BlobBody::of(&held, part)))
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        let runs = self.runs();
        let run = runs.held.get(run_id);
        let size = |blob| Some((run?.get(blob)?.len() - SALT_BYTES) as u64);
        Ok(blobs.iter().map(size).collect())
    }

    async fn delete(&self, run_id: &Id, what: &Deleting) -> PortCall<()> {
        let mut runs = self.runs();
        let Some(run) = runs.held.get_mut(run_id) else {
            return Ok(());
        };
        match what {
            Deleting::All => run.clear(),
            Deleting::Only(ids) => ids.iter().for_each(|id| {
                run.remove(id);
            }),
            Deleting::Except(ids) => {
                let kept: HashSet<&String> = ids.iter().collect();
                run.retain(|id, _| kept.contains(id));
            }
        }
        Ok(())
    }

    async fn close(&self, run_id: &Id) -> PortCall<()> {
        let mut runs = self.runs();
        runs.held.remove(run_id);
        runs.closed.insert(run_id.clone());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn no_debug_form_shows_what_a_blob_holds() {
        let run_id = Id::new("run-1").unwrap();
        let blobs = MemoryBlobs::default();
        let mut writer = BlobWriter::new(None);
        writer.write(b"abc").unwrap();
        let written = format!("{writer:?}");
        let put = blobs.commit(&run_id, writer).unwrap();
        let body = blobs.get(&run_id, &put.blob, BlobPart::Content).await;
        let body = body.unwrap().unwrap();
        assert_eq!(body.bytes, b"abc");
        for shown in [written, format!("{body:?}"), format!("{blobs:?}")] {
            assert!(!shown.contains("97, 98, 99"), "{shown}");
        }
    }

    #[tokio::test]
    async fn a_closed_run_refuses_a_put_before_its_size_is_judged() {
        let run_id = Id::new("run-1").unwrap();
        let blobs = MemoryBlobs::default();
        blobs.close(&run_id).await.unwrap();
        let short = BlobWriter::new(Some(3));
        let refused = blobs.commit(&run_id, short);
        assert!(matches!(refused, Err(PutError::Closed(_))));
    }

    #[tokio::test]
    async fn a_put_begun_after_the_close_is_refused_as_closed_whatever_its_size() {
        let run_id = Id::new("run-1").unwrap();
        let blobs = MemoryBlobs::default();
        blobs.close(&run_id).await.unwrap();
        let refused = blobs.put(&run_id, Some(2), b"abc").await;
        assert!(matches!(refused, Err(PutError::Closed(_))), "{refused:?}");
    }
}
