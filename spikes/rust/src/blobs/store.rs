//! A run's blobs (§3.7): bytes under the hash of 16 random bytes and them,
//! so a name says nothing of content that is gone.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use crate::event::Failure;
use crate::hex;
use crate::ports::PortCall;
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
    std::fs::File::open("/dev/urandom")
        .and_then(|mut source| source.read_exact(&mut bytes))
        .expect("the system's random source answers");
    bytes
}

/// How a store refuses what comes for a run it closed: it was erased whole
/// or deleted, and takes nothing more.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("run {0} is closed: it was erased or deleted, and takes nothing more")]
pub struct RunClosed(pub String);

impl RunClosed {
    pub fn failure(&self) -> Failure {
        Failure::new("run-closed", self.to_string())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PutError {
    /// The bytes were not the size the put stated.
    #[error("a blob put sent {0} bytes, not the size it stated")]
    Size(u64),
    #[error(transparent)]
    Closed(#[from] RunClosed),
}

/// A blob's name, and how many bytes of content it holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutResult {
    pub blob: String,
    pub size: u64,
}

/// Part of a blob's content.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ByteRange {
    pub offset: u64,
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

/// A get's answer: the content's whole size, whatever part was asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlobBody {
    pub size: u64,
    pub bytes: Vec<u8>,
}

impl BlobBody {
    /// What a get answers of a blob's stored form.
    pub fn of(held: &[u8], range: Option<ByteRange>, stored: bool) -> Self {
        let content = held.get(SALT_BYTES..).unwrap_or_default();
        let size = content.len() as u64;
        if stored {
            let bytes = held.to_vec();
            return Self { size, bytes };
        }
        let ByteRange { offset, length } = served_range(size, range);
        let at = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
        let bytes = content[at(offset)..at(offset + length)].to_vec();
        Self { size, bytes }
    }
}

/// The blobs a delete takes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Deleting {
    All,
    Only(Vec<String>),
    Except(Vec<String>),
}

pub trait BlobStore: Send + Sync {
    /// Keeps `bytes` under a name of their own, refused when they are not
    /// the `size` stated.
    fn put(&self, run_id: &str, size: Option<u64>, bytes: &[u8]) -> Result<PutResult, PutError>;
    /// A blob's content, or its stored form with the salt first.
    fn get(
        &self,
        run_id: &str,
        blob: &str,
        range: Option<ByteRange>,
        stored: bool,
    ) -> Option<BlobBody>;
    /// A blob's content size.
    fn stat(&self, run_id: &str, blob: &str) -> Option<u64>;
    fn delete(&self, run_id: &str, what: &Deleting) -> PortCall<()>;
    /// Deletes every blob of the run and takes no more for it.
    fn close(&self, run_id: &str) -> PortCall<()>;
}

/// A put as its bytes come: hashed whole once they end, and kept by
/// nothing until then.
#[derive(Debug)]
pub struct BlobWriter {
    stored: Vec<u8>,
    expected: Option<u64>,
}

impl BlobWriter {
    /// `restored`: the bytes are a blob's stored form, its salt among them,
    /// and `size` is still its content's.
    pub fn new(size: Option<u64>, restored: bool) -> Self {
        let salt: [u8; SALT_BYTES] = random_bytes();
        Self {
            stored: if restored { Vec::new() } else { salt.to_vec() },
            expected: size,
        }
    }

    pub fn write(&mut self, bytes: &[u8]) {
        self.stored.extend(bytes);
    }

    /// The name and stored form of the bytes written.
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
#[derive(Debug, Default)]
pub struct MemoryBlobs(Mutex<Runs>);

#[derive(Debug, Default)]
struct Runs {
    held: HashMap<String, HashMap<String, Vec<u8>>>,
    closed: HashSet<String>,
}

impl MemoryBlobs {
    fn runs(&self) -> MutexGuard<'_, Runs> {
        self.0.lock().expect("no holder of the lock panics")
    }

    /// Keeps what a writer took, unless the run was closed as it came.
    pub fn commit(&self, run_id: &str, writer: BlobWriter) -> Result<PutResult, PutError> {
        let mut runs = self.runs();
        if runs.closed.contains(run_id) {
            return Err(RunClosed(run_id.into()).into());
        }
        let (put, stored) = writer.finish()?;
        let run = runs.held.entry(run_id.into()).or_default();
        run.entry(put.blob.clone()).or_insert(stored);
        Ok(put)
    }

    /// Whether any run holds a blob, as a test of what is left reads it.
    pub fn count(&self, run_id: &str) -> usize {
        self.runs().held.get(run_id).map_or(0, HashMap::len)
    }
}

impl BlobStore for MemoryBlobs {
    fn put(&self, run_id: &str, size: Option<u64>, bytes: &[u8]) -> Result<PutResult, PutError> {
        let mut writer = BlobWriter::new(size, false);
        writer.write(bytes);
        self.commit(run_id, writer)
    }

    fn get(
        &self,
        run_id: &str,
        blob: &str,
        range: Option<ByteRange>,
        stored: bool,
    ) -> Option<BlobBody> {
        let runs = self.runs();
        let held = runs.held.get(run_id)?.get(blob)?;
        Some(BlobBody::of(held, range, stored))
    }

    fn stat(&self, run_id: &str, blob: &str) -> Option<u64> {
        let runs = self.runs();
        let held = runs.held.get(run_id)?.get(blob)?;
        Some((held.len() - SALT_BYTES) as u64)
    }

    fn delete(&self, run_id: &str, what: &Deleting) -> PortCall<()> {
        let mut runs = self.runs();
        let Some(run) = runs.held.get_mut(run_id) else {
            return Ok(());
        };
        match what {
            Deleting::All => run.clear(),
            Deleting::Only(ids) => ids.iter().for_each(|id| {
                run.remove(id);
            }),
            Deleting::Except(ids) => run.retain(|id, _| ids.contains(id)),
        }
        Ok(())
    }

    fn close(&self, run_id: &str) -> PortCall<()> {
        let mut runs = self.runs();
        runs.held.remove(run_id);
        runs.closed.insert(run_id.into());
        Ok(())
    }
}
