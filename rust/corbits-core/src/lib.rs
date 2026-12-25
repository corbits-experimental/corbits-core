#![doc = include_str!("../README.md")]
#![warn(missing_docs)]

// The derive writes `::corbits_core`, in this crate's own tests too.
extern crate self as corbits_core;

pub mod agent;
pub mod blobs;
pub mod codec;
pub mod crypto;
pub mod director;
pub mod document;
pub mod event;
pub mod executor;
pub mod integrity;
pub mod integrity_sha256;
pub mod json;
pub mod local;
pub mod modules;
pub mod name;
pub mod node;
pub mod ports;
pub mod readers;
pub mod refs;
pub mod report;
pub mod state;
pub mod testing;
pub mod time;
pub mod tool;
pub mod transition;
pub mod transport;
#[cfg(feature = "http")]
pub mod worker;
pub mod workflow;

mod arguments;
mod cancelled;
mod director_fn;
mod draft;
mod gates;
mod guard;
mod heard;
mod ids;
mod in_words;
mod locks;
mod misfit;
mod names;
mod parked;
mod parked_words;
mod recent;
mod runs;
mod sealed;
mod served;
mod serving;
mod shaped;
mod standing;
mod values;

pub use agent::Agent;
pub use arguments::Arguments;
pub use async_trait::async_trait;
pub use corbits_core_derive::{tool, Shaped};
pub use director::{Cause, Command, Director, DirectorError, Draft, Gate, On};
pub use director_fn::DirectorFn;
pub use document::WorkflowDocument;
pub use event::shapes::GateAnswer;
pub use event::text::Principal;
pub use event::{Failure, Id, Name};
pub use executor::Executor;
pub use local::{Follow, LocalRuntime, Run, RuntimeError};
pub use modules::Shape;
pub use names::{
    ChildReply, DirectorName, NamesDirector, SignalName, SignalReply, StepName, ToolName, ToolReply,
};
pub use node::drive::Removal;
pub use ports::stores::Stores;
pub use readers::OpenGate;
pub use report::{RunReport, WaitingOn};
pub use runs::Runs;
pub use serde_json::json;
pub use served::{BuildError, OpFn};
pub use serving::Serving;
pub use shaped::Shaped;
pub use standing::{FailedAt, NotUndone, Standing, Waiting, WaitsFor};
pub use state::{RunState, RunStatus};
pub use tool::{Tool, ToolAnswer, ToolUse};
pub use values::ValueError;
#[cfg(feature = "http")]
pub use worker::Worker;
pub use workflow::{Flow, Workflow};

/// What `#[tool]` and `#[derive(Shaped)]` write calls of. No part of the API.
#[doc(hidden)]
pub mod __private {
    pub use crate::arguments::{sent, told, with, Answers, NoResult, Probe};
    pub use crate::shaped::{shape_of, tagged};
    pub use corbits_core_derive::{__call, __later};
    pub use serde;
}

// Public for the conformance harness, which is a crate of its own, and no part
// of the API: these change in any release.
#[doc(hidden)]
pub mod child;
#[doc(hidden)]
pub mod commands;
#[doc(hidden)]
pub mod fnv;
#[doc(hidden)]
pub mod frames;
#[doc(hidden)]
pub mod hex;
#[doc(hidden)]
pub mod hydrate;
#[doc(hidden)]
pub mod problems;
#[doc(hidden)]
pub mod sha256;
#[doc(hidden)]
pub mod wire_shapes;

/// A tool's call in a workflow document, with its arguments as in
/// `flow.call(charge { .. })`, but what a run will know in the place of what
/// is known now: `call!(charge { order: order.id, cents: 500 })`. It is a
/// [`NewStep`](document::NewStep), for a [`DocumentBuilder`] to add.
///
/// The compiler checks each argument against the tool's own. A field is a
/// [`Later`](document::Later) or a value of now, and needs no `&` and no
/// `clone`; one that is a struct or a list may be written out in place.
///
/// [`DocumentBuilder`]: document::DocumentBuilder
#[doc(hidden)]
#[macro_export]
macro_rules! call {
    ($($call:tt)*) => { $crate::__private::__call!([$crate] $($call)*) };
}

/// A struct whose fields a run will know, or a value of now, as a
/// [`Later`](document::Later): `later!(Receipt { number: paid.number, cents: 500 })`.
/// It takes what [`call!`](document::call) takes, of any `#[derive(Shaped)]`.
#[doc(hidden)]
#[macro_export]
macro_rules! later {
    ($($value:tt)*) => { $crate::__private::__later!([$crate] $($value)*) };
}
