//! The stores one set of runs lives in, given whole to whoever works on them.

use std::fmt;
use std::sync::Arc;

use super::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use super::{Inbox, Lease, LogStore, NodeInbox, NodeLease, NodeLog};
use crate::blobs::spilling::SpillingLog;
use crate::blobs::store::{BlobStore, MemoryBlobs};
use crate::event::shapes::MediaSource;
use crate::event::text::{BlobName, MediaType};
use crate::event::{Failure, Id};
use crate::integrity::{Scheme, SealingLog};
use crate::local::RuntimeError;
use crate::node::NodeError;
use crate::time::{system_clock, Clock};

/// Where runs are kept. A clone is the same stores.
///
/// The methods put what wraps a log in the one order that holds, and panic at
/// any other. A field set by hand is taken as it is, and no such mistake is
/// told.
#[derive(Clone)]
#[non_exhaustive]
pub struct Stores {
    /// The runs' logs.
    pub log: Arc<dyn NodeLog>,
    /// Who holds each run.
    pub lease: Arc<dyn NodeLease>,
    /// The inputs queued for each run.
    pub inbox: Arc<dyn NodeInbox>,
    /// Bytes, and the values too large for a log.
    pub blobs: Option<Arc<dyn BlobStore>>,
    /// What they tell the time by, when that is known here.
    pub(crate) clock: Option<Clock>,
    /// The log as [`spill_over`](Self::spill_over) left it.
    pub(crate) spilling: Option<Arc<dyn NodeLog>>,
}

impl Stores {
    /// Stores of your own, with no blobs: every value stays in its event.
    pub fn new(
        log: impl NodeLog + 'static,
        lease: impl NodeLease + 'static,
        inbox: impl NodeInbox + 'static,
    ) -> Self {
        Self {
            log: Arc::new(log),
            lease: Arc::new(lease),
            inbox: Arc::new(inbox),
            blobs: None,
            clock: None,
            spilling: None,
        }
    }

    /// These stores, with bytes and large values kept in `blobs`.
    ///
    /// # Panics
    ///
    /// After [`spill_over`](Self::spill_over), whose values went to the blobs
    /// there were.
    #[must_use]
    #[track_caller]
    pub fn with_blobs(self, blobs: impl BlobStore + 'static) -> Self {
        assert!(
            !self.is_spilling(),
            "stores: give them blobs before `spill_over`"
        );
        let blobs: Option<Arc<dyn BlobStore>> = Some(Arc::new(blobs));
        Self { blobs, ..self }
    }

    /// These stores, with each event of a log chained to the one before it, and
    /// signed when `scheme` signs: a [`SealingLog`] in front of the log.
    /// [`verify_log`](crate::integrity::verify_log) checks one.
    ///
    /// # Panics
    ///
    /// After [`spill_over`](Self::spill_over): what is sealed is what is
    /// stored, so the values leave an event before it is sealed.
    #[must_use]
    #[track_caller]
    pub fn sealed_by(self, scheme: impl Scheme + 'static) -> Self {
        assert!(
            !self.is_spilling(),
            "stores: seal a log before `spill_over`"
        );
        let log = Arc::new(SealingLog::new(self.log, Arc::new(scheme)));
        Self { log, ..self }
    }

    /// These stores, with every value of more than `bytes` bytes of JSON in a
    /// blob and not in its event: at 0 every one, so that a run can be erased
    /// whole. A runtime does so by itself with one of over 16 KiB.
    ///
    /// # Panics
    ///
    /// When there are no blobs to keep them in.
    #[must_use]
    #[track_caller]
    pub fn spill_over(self, bytes: usize) -> Self {
        assert!(
            self.blobs.is_some(),
            "stores: nowhere to spill to, give them blobs first"
        );
        let log = SpillingLog::new(self.log, self.blobs.clone());
        let log: Arc<dyn NodeLog> = Arc::new(log.spill_over(bytes));
        Self {
            spilling: Some(log.clone()),
            log,
            ..self
        }
    }

    /// Whether the log is still the one that [`spill_over`](Self::spill_over)
    /// made: another may have been set in its place.
    fn is_spilling(&self) -> bool {
        let made = self.spilling.as_ref();
        made.is_some_and(|made| Arc::ptr_eq(made, &self.log))
    }

    /// Puts bytes beside a run, `image/png` say, and answers what a block of its
    /// input, or of an answer to its gate, names them by. The run may be one
    /// that is yet to start, by the id it will have: bytes for one that never
    /// does stay until someone deletes them. [`Run::attach`](crate::Run::attach)
    /// does it for a run there is.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a media type that is none or when there are no
    /// blobs, and as the blob store fails.
    pub async fn attach(
        &self,
        run_id: &Id,
        bytes: &[u8],
        media_type: &str,
    ) -> Result<MediaSource, RuntimeError> {
        let media_type = MediaType::new(media_type).map_err(|why| RuntimeError::invalid(&why))?;
        let Some(blobs) = &self.blobs else {
            let why = "these stores have no blobs to attach to";
            return Err(RuntimeError::Refused(Failure::new("invalid-request", why)));
        };
        let put = blobs.put(run_id, Some(bytes.len() as u64), bytes).await;
        let put = put.map_err(|why| RuntimeError::from(NodeError::from(why)))?;
        Ok(MediaSource::Blob {
            blob: BlobName::new(put.blob).map_err(|why| RuntimeError::store(&why))?,
            media_type,
            size: put.size,
        })
    }

    /// Stores in memory, gone with the process. They go by the system's
    /// clock: with another, [`in_memory_at`](Self::in_memory_at) it.
    pub fn in_memory() -> Self {
        Self::in_memory_at(&system_clock())
    }

    /// Stores in memory that tell the time by `clock`, as whatever is built
    /// on them does unless it is given a clock.
    pub fn in_memory_at(clock: &Clock) -> Self {
        let lease = MemoryLease::new(clock.clone());
        let inbox = MemoryInbox::new(clock.clone());
        let stores = Self::new(MemoryLogStore::default(), lease, inbox);
        Self {
            clock: Some(clock.clone()),
            ..stores.with_blobs(MemoryBlobs::default())
        }
    }
}

impl fmt::Debug for Stores {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Stores").finish_non_exhaustive()
    }
}

/// The part of [`Stores`] an executor works on, and all a hub gives one:
/// made `.into()` of either.
#[derive(Clone)]
pub struct ExecutorStores {
    pub(crate) log: Arc<dyn LogStore>,
    pub(crate) lease: Arc<dyn Lease>,
    pub(crate) inbox: Arc<dyn Inbox>,
    pub(crate) blobs: Option<Arc<dyn BlobStore>>,
    pub(crate) clock: Option<Clock>,
}

impl fmt::Debug for ExecutorStores {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ExecutorStores").finish_non_exhaustive()
    }
}

impl From<Stores> for ExecutorStores {
    fn from(stores: Stores) -> Self {
        Self {
            log: stores.log,
            lease: stores.lease,
            inbox: stores.inbox,
            blobs: stores.blobs,
            clock: stores.clock,
        }
    }
}

#[cfg(feature = "http")]
impl From<Arc<super::http::HttpPorts>> for ExecutorStores {
    fn from(hub: Arc<super::http::HttpPorts>) -> Self {
        Self {
            log: hub.clone(),
            lease: hub.clone(),
            inbox: hub.clone(),
            blobs: Some(hub),
            clock: None,
        }
    }
}
