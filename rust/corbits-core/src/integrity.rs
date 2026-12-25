//! The chained log (§2.4): a scheme links each event to the one before it,
//! a [`SealingLog`] in front of a store seals what it appends, and
//! [`verify_log`] checks a whole log.

mod sealing;

use async_trait::async_trait;
use serde_json::Value;

pub use sealing::SealingLog;

use crate::blobs::seq_at;
use crate::blobs::spill::is_filled;
use crate::event::number::read_integers;
use crate::event::{NewEvent, FORMAT};
use crate::ports::PortCall;

/// What a scheme found of a chain: who signed each event, or the first that
/// is wrong.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// Every link holds, and every proof there is.
    Whole {
        /// For each event in order, the key whose proof holds on it, or
        /// `None` for one that carries none. Whether the key is to be
        /// trusted is not judged.
        signers: Vec<Option<String>>,
    },
    /// An event does not continue the chain. Those before it do.
    Broken {
        /// Its place among the events given, from 0.
        index: usize,
        /// What is wrong with it, in words.
        reason: String,
    },
}

/// How a log's events are linked, and signed when it signs.
///
/// [`Sha256Scheme`](crate::integrity_sha256::Sha256Scheme) is the one the
/// protocol gives.
#[async_trait]
pub trait Scheme: Send + Sync {
    /// The tag every `prev` it writes begins with, before a `-`.
    fn id(&self) -> &str;

    /// `events` with the `prev`, and the `proof` when it signs, that chain
    /// them after `head`, or as a run's first when there is none. All else
    /// of each event is kept, and a proof it was given dropped.
    ///
    /// # Errors
    ///
    /// When what signs could not answer, a key service unreachable, say.
    async fn seal(&self, head: Option<&NewEvent>, events: Vec<NewEvent>)
        -> PortCall<Vec<NewEvent>>;

    /// Whether `events` continue from `head`: every `prev`, and every
    /// `proof` one carries. The events are JSON as a log holds them, so a
    /// reader judges a log it cannot parse.
    fn verify(&self, head: Option<&Value>, events: &[Value]) -> Report;
}

/// What of an event a link covers: all but its proof, and its `seq`, which
/// the store assigns after.
pub fn chain_content(event: &Value) -> Value {
    let mut covered = event.clone();
    if let Value::Object(fields) = &mut covered {
        fields.shift_remove("proof");
        fields.shift_remove("seq");
    }
    covered
}

/// The tag of the scheme that wrote `prev`.
pub fn scheme_tag(prev: &str) -> &str {
    prev.split_once('-').map_or("", |(tag, _)| tag)
}

/// What [`verify_log`] says of a log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LogVerdict {
    /// The chain holds from the first event to the last one given.
    Whole {
        /// The id of the scheme that chained it.
        scheme: String,
        /// The key whose proof holds on each event, in order, `None` for an
        /// unsigned one.
        signers: Vec<Option<String>>,
    },
    /// The log is not chained whole, or not by a scheme or a key it was to
    /// be.
    Broken {
        /// The first seq that is wrong, 0 for a log of no events.
        seq: u64,
        /// What is wrong there, in words that begin `seq <n>:`.
        reason: String,
    },
}

fn bad(seq: u64, why: impl std::fmt::Display) -> LogVerdict {
    LogVerdict::Broken {
        seq,
        reason: format!("seq {seq}: {why}"),
    }
}

/// Why a log cannot be verified at all, whatever its chain says: an event out
/// of its place, of another format, or not as it is stored.
fn unreadable(events: &[Value]) -> Option<LogVerdict> {
    let mut placed = events.iter().zip(1..);
    if let Some((_, at)) = placed.find(|(event, at)| seq_at(event) != Some(*at)) {
        return Some(bad(at, "it is out of place"));
    }
    events.iter().zip(1..).find_map(|(event, at)| {
        let mut format = event["v"].clone();
        read_integers(&mut format);
        if format != FORMAT {
            let reason = format!("format {format}, and this reader reads up to {FORMAT}");
            return Some(bad(at, reason));
        }
        let filled = "it holds a value its blobs name: verify a log as stored, then fill it";
        is_filled(event).then(|| bad(at, filled))
    })
}

/// Whether the chain of a log read from seq 1 holds under one of `schemes`
/// and, given `trusted`, every event is signed by one of those keys.
///
/// A log is verified as stored, its values still in their blobs. What the
/// chain cannot show is the caller's to check:
///
/// - Events dropped from the end leave a shorter log that verifies, signed
///   or not. Compare the last event's link, or its seq, with one kept
///   elsewhere.
/// - With no proofs, an edit of the last event shows nowhere, and whoever
///   can write the log can chain it anew. With `trusted` as `None`, an
///   unsigned event passes.
/// - Another run's log verifies as well as the one asked for: compare its
///   `runId`.
/// - A number is covered as the double it is read as, so an integer past
///   2^53 that JSON spells in another way verifies the same. Read the log
///   through [`parse_event`](crate::event::parse_event), which reads the
///   number that was covered.
pub fn verify_log(
    events: &[Value],
    schemes: &[&dyn Scheme],
    trusted: Option<&[String]>,
) -> LogVerdict {
    if let Some(unreadable) = unreadable(events) {
        return unreadable;
    }
    let Some(first) = events.first() else {
        return bad(0, "the log is empty");
    };
    let Some(prev) = first["prev"].as_str() else {
        return bad(1, "it carries no prev: the log is not chained");
    };
    let tag = scheme_tag(prev);
    let Some(scheme) = schemes.iter().find(|scheme| scheme.id() == tag) else {
        return bad(
            1,
            format!("the log is chained with \"{tag}\", not a scheme this reader knows"),
        );
    };
    let signers = match scheme.verify(None, events) {
        Report::Broken { index, reason } => return bad(index as u64 + 1, reason),
        Report::Whole { signers } => signers,
    };
    if let Some(trusted) = trusted {
        let untrusted =
            |key: &Option<String>| !key.as_ref().is_some_and(|key| trusted.contains(key));
        if let Some(index) = signers.iter().position(untrusted) {
            return bad(
                index as u64 + 1,
                match signers[index] {
                    None => "it is unsigned",
                    Some(_) => "it is signed by a key not trusted",
                },
            );
        }
    }
    LogVerdict::Whole {
        scheme: scheme.id().to_string(),
        signers,
    }
}
