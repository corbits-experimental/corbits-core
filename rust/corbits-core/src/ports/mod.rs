//! What this crate asks of the world: the stores an [`Executor`] runs on,
//! what a [`Node`] asks of the same stores beyond that, and the [`driven`]
//! ports a director's intents reach.
//!
//! [`memory`] holds the stores in one process, and with the `http` feature
//! `http::HttpPorts` reaches a node's. A store of your own implements
//! [`LogStore`], [`Lease`] and [`Inbox`], and [`NodeLog`], [`NodeLease`] and
//! [`NodeInbox`] when a node is to run on it. Each trait takes
//! [`async_trait`](macro@async_trait).
//!
//! # Errors
//!
//! A refusal the protocol names is an answer: [`AppendResult::Err`],
//! [`AcquireResult::Held`]. A [`PortError`] is a store that could not
//! answer, and says nothing of whether the call took effect.
//!
//! # Cancellation
//!
//! Every caller drops a call it no longer waits for: an executor that is
//! stopped or loses its lease drops whatever it was asking. So a method's
//! future may be dropped at any `await`, and by then its effect has
//! happened whole or not at all. Its caller cannot tell which.
//!
//! [`Executor`]: crate::executor::Executor
//! [`Node`]: crate::node::drive::Node

mod answers;
pub mod driven;
mod error;
#[cfg(feature = "http")]
pub mod http;
pub mod log;
pub mod memory;
pub mod node;
mod requests;
pub mod stores;

use std::sync::Arc;

pub use async_trait::async_trait;

pub use answers::{AcquireResult, AppendError, AppendResult, ReleaseResult, RenewResult};
pub use error::{PortCall, PortError, PortErrorKind};
pub use log::parse_append;
pub use node::{Abandoned, Holder, Listening, NodeInbox, NodeLease, NodeLog, RunsPage, Waiting};
pub use requests::{
    AckRequest, AcquireRequest, AppendRequest, ListRunsRequest, PullRequest, ReadRequest,
    ReleaseRequest, RenewRequest, WaitingRequest,
};

use crate::event::{Event, NewInput};

/// The store of record: each run's log, as much of it as an executor uses.
#[async_trait]
pub trait LogStore: Send + Sync {
    /// Appends the request's events, all or none, and answers the log's new
    /// head. An answer of [`AppendResult::Ok`] promises that the events
    /// outlive whatever the store promises to outlive.
    ///
    /// [`append_verdict`](log::append_verdict) decides what is refused, and
    /// must be judged and written as one step for a run:
    ///
    /// - A batch the log already holds whole, where it was to go, is a
    ///   retry, answered `Ok` whatever has happened since.
    /// - A lease below the highest that has appended is
    ///   [`AppendError::LeaseLost`]. That lease is part of the log, so a
    ///   fence, an append of no events, is recorded too.
    /// - A head other than `expected_seq` is
    ///   [`AppendError::SequenceConflict`], and an event id that is taken
    ///   [`AppendError::DuplicateEvent`].
    ///
    /// A request that [`check_append`](log::check_append) refuses is a
    /// [`PortError`] with nothing written.
    ///
    /// # Cancellation
    ///
    /// Dropped, an append is written whole or not at all. The caller sends
    /// the same batch again to learn which.
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult>;

    /// The run's events from `from_seq` on, in order, as they were
    /// appended. A run the store does not know has none. `limit` and
    /// `max_bytes` cut the answer short, but `max_bytes` never to nothing.
    ///
    /// # Errors
    ///
    /// A log that holds an event of a format this crate does not read is of
    /// kind [`PortErrorKind::UnsupportedFormat`].
    ///
    /// # Cancellation
    ///
    /// A read changes nothing, and may be dropped at any time.
    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>>;
}

#[async_trait]
impl<T: LogStore + ?Sized> LogStore for Arc<T> {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        (**self).append(req).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        (**self).read(req).await
    }
}

/// The exclusive right to append to a run, for a time.
///
/// A lease keeps two executors from doing one run's work twice. It is the
/// log that keeps a holder whose lease ran out from appending, by the
/// lease's number.
#[async_trait]
pub trait Lease: Send + Sync {
    /// Takes the run for `ttl_ms`, when no one holds it. Each lease of a run
    /// is numbered above every one before it, from 1, for as long as the
    /// store lives.
    ///
    /// # Cancellation
    ///
    /// Dropped, the lease may have been taken. It then runs out by itself.
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult>;

    /// Keeps the run for `ttl_ms` from now. A lease that has run out is
    /// [`RenewResult::Lost`] even when no one has taken the run since.
    ///
    /// # Cancellation
    ///
    /// Dropped, the lease may have been renewed or not.
    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult>;

    /// Gives the run back. Its last lease can be given back even once it ran
    /// out. Given back again it is answered the same, and changes nothing
    /// unless it is now to `retire` the run.
    ///
    /// # Cancellation
    ///
    /// Dropped, the lease may have been given back. It runs out if not.
    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult>;
}

/// Inputs on their way into a run, as an executor takes them. Pushing them
/// is a node's: [`NodeInbox`].
#[async_trait]
pub trait Inbox: Send + Sync {
    /// The run's inputs that are due, in the order they were pushed. None is
    /// removed: each is answered again until it is acked. With none due it
    /// waits `wait_ms` for one, and answers none when the time is up or the
    /// run is closed.
    ///
    /// # Cancellation
    ///
    /// A pull changes nothing, and may be dropped at any time. An executor
    /// drops one that waits whenever something else happens first.
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>>;

    /// Removes the inputs named. One that is not queued is no error.
    ///
    /// # Cancellation
    ///
    /// Dropped, some of the inputs may be left. They are pulled again, and
    /// the run knows them by their ids.
    async fn ack(&self, req: AckRequest) -> PortCall<()>;
}
