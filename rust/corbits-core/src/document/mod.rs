//! A workflow that is data: a JSON document, stored, sent, drawn or made by
//! a program, that a worker in any language runs alike.
//!
//! **Which of the two?** When Rust knows the steps and runs them itself, write
//! a [`Workflow`](crate::Workflow), an async function. When the steps are to
//! be stored, sent, drawn, changed or run by a program in another language, or
//! are made from settings, make a [`WorkflowDocument`] with a
//! [`DocumentBuilder`]. One that a user, a database or a model hands you is
//! loaded:
//!
//! ```
//! use corbits_core::document::Registry;
//! use corbits_core::{tool, Failure, LocalRuntime, WorkflowDocument};
//!
//! /// Sets the goods aside.
//! #[tool]
//! async fn reserve(sku: String) -> Result<String, Failure> { Ok(format!("R-{sku}")) }
//!
//! # tokio::runtime::Runtime::new()?.block_on(async {
//! // 1. Is it a workflow? Every mistake is told with its line and column.
//! let document: WorkflowDocument = r#"{
//!     "id": "shop/order",
//!     "steps": { "reserve": { "tool": "reserve" } },
//!     "output": { "from": "steps.reserve.output" }
//! }"#.parse()?;
//!
//! // 2. Does this program have what it names?
//! let registry = Registry::new().tool(reserve::tool());
//! for need in registry.missing(&document) {
//!     println!("missing: {need}"); // tool reserve, for step reserve
//! }
//!
//! // 3. Run it, as any director.
//! let order = registry.load(&document)?;
//! let runtime = LocalRuntime::builder().build()?;
//! let run = runtime.start(&order, corbits_core::json!({ "sku": "lamp" })).await?;
//! assert_eq!(run.output::<String>().await?, "R-lamp");
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! # })?;
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```
//!
//! # Making one
//!
//! [`DocumentBuilder::add`] takes a step and gives what stands for its result,
//! a [`Later`]. Hand that, or a field of it, to a later step, in the place
//! where the async function hands the value:
//!
//! ```
//! use corbits_core::document::{call, DocumentBuilder, Later};
//! use corbits_core::{tool, Shaped};
//! use serde::{Deserialize, Serialize};
//! use std::time::Duration;
//!
//! #[derive(Serialize, Deserialize, Shaped)]
//! struct Order { id: String, item: String, cents: u32, gift: bool }
//! #[derive(Serialize, Deserialize, Shaped)]
//! struct Payment { number: String }
//!
//! /// Sets the goods aside, and answers their shelf.
//! #[tool]
//! fn reserve(item: String) -> String { format!("shelf of {item}") }
//! /// Charges the card.
//! #[tool]
//! fn charge(order: String, cents: u32) -> Payment { Payment { number: format!("{order}-{cents}") } }
//! /// Puts the goods back.
//! #[tool]
//! fn release(shelf: String, why: String) {}
//! /// Wraps the goods, and answers in what.
//! #[tool]
//! fn wrap(shelf: String) -> String { "paper".into() }
//! /// Sends the goods.
//! #[tool]
//! fn ship(shelf: String, wrapped: String) {}
//!
//! let mut doc = DocumentBuilder::new("shop/order");
//! let order: Later<Order> = doc.input();
//!
//! let shelf = doc.add("shelf", call!(reserve { item: order.item }));
//!
//! // A failure: `release` cleans up, and the run fails as the charge did.
//! let paid = call!(charge { order: order.id, cents: order.cents })
//!     .after(&shelf)
//!     .retry(3, Duration::from_secs(10))
//!     .compensate_with("release", |failed| call!(release { shelf: shelf, why: failed.message }));
//! let paid = doc.add("paid", paid);
//!
//! // A branch: what a skipped step gives has no value, so say what to read then.
//! let wrapped = call!(wrap { shelf: shelf }).after(&paid).when(&order.gift);
//! let wrapped = doc.add("wrap", wrapped).or("nothing");
//! doc.add("ship", call!(ship { shelf: shelf, wrapped: wrapped }).after(&paid));
//!
//! doc.output(&paid.number);
//! let document = doc.build()?; // checked as one that is loaded is
//! # assert_eq!(document.steps().count(), 5);
//! # assert!(document.notes().is_empty(), "{:?}", document.notes());
//! # Ok::<(), corbits_core::document::InvalidDocument>(())
//! ```
//!
//! **What comes after what.** A step begins as soon as all that it reads is
//! there, so two that read nothing of each other run at once, in whatever
//! order they are written. `.after(&step)` has one wait for another: `paid`
//! reads nothing of `shelf`, and without its `after` the card is charged for
//! goods that may be gone.
//!
//! - A branch is a [`when`](NewStep::when) on a step, or
//!   [`DocumentBuilder::when`] for several, and its other side is
//!   `order.gift.not()`. Where the two meet again, [`or`](Later::or) reads
//!   whichever ran: `laptop.or(&desk).or("none")`.
//! - `compensate_with` is not the `undo` of a [`Flow`](crate::Flow), which
//!   takes back what is *done* when a later step fails. It cleans up after the
//!   very step that failed, as `release` does after `paid`.
//! - A tool that fails gives its step the code `tool-error`, whatever code its
//!   [`Failure`](crate::Failure) has: only the words of that are in the step's
//!   message. A later step reads both, by `paid.error()`.
//! - A step for each item of a list the run has is a [`map`], and one again
//!   until a function says stop is a [`loop_while`]. A list your program has
//!   now is Rust's own `for` around `doc.add(..)`.
//! - A document computes nothing. `order.cents + 1` is a [`compute`] step's,
//!   by the name of a function the [`Registry`] holds.
//! - A tool that answers a bare number, a list or a bool leaves text, `"800"`.
//!   Have it answer a struct that derives [`Shaped`](crate::Shaped), and its
//!   fields can be read.
//!
//! One that is stored is changed the same way, and all that is not said again
//! stays:
//!
//! ```
//! use corbits_core::document::{tool, DocumentBuilder, StepRef};
//! # use corbits_core::WorkflowDocument;
//! # let stored: WorkflowDocument = r#"{ "id": "shop/order", "steps": { "paid": { "tool": "charge" } } }"#.parse()?;
//! # use std::time::Duration;
//!
//! let mut doc = DocumentBuilder::from(&stored);
//! let paid: StepRef<String> = doc.step("paid"); // its type is your word
//! doc.change("paid", |step| step.retry(5, Duration::from_secs(60)));
//! doc.add("mail", tool("mail").input(&paid));
//! let changed = doc.build()?;
//!
//! let told: Vec<String> = stored.changes(&changed).iter().map(ToString::to_string).collect();
//! assert_eq!(told, ["step paid changed: retry", "step mail added"]);
//! # Ok::<(), corbits_core::document::InvalidDocument>(())
//! ```
//!
//! # What may not be meant
//!
//! A document that loads can still do what its author did not think of: a
//! step that is skipped with the one before it, a tool that is handed a key
//! it does not take. [`Registry::notes`] tells of those, each at its place.
//! They refuse nothing, for another program may mean them.
//!
//! # When a document changes
//!
//! Its hash covers its steps and all that its names stand for: the tools it
//! lists, the version of a function, the hash of an agent. So hold the
//! version a run began with as a `previous` director, and the run ends as
//! it began. While a runtime or a worker runs, tell its
//! [`Serving`](crate::Serving) of a new version: it keeps the one before as
//! that, until it is told to forget it.
//!
//! When that is not held, the run goes on under the new document, and nobody
//! is asked. What it began stands and what it did is not done again; what it
//! has not begun is begun as the new document says. Its log names the new
//! hash from then on.
//!
//! Only the steps are judged, against the log. A run that did a step which
//! the new document has not, or is in one that is of another kind there, is
//! parked at a gate `workflow-changed-<k>`, whose request is `{ problem: {
//! why: "version", stepsNoLongerThere, stepsOfAnotherKind } }` and whose
//! [`parked`](crate::event::decision::GateOpened::parked) holds the two hashes.
//! What comes meanwhile is booked, and nothing begins. Once the version it last went on under is held again, as a
//! `previous` director too, it goes back to that at the next thing it hears.
//! Approved while that is not held, it goes on under the new steps; denied, it
//! fails with [`CHANGED`]. [`LoadedDocument::takes_over`] lets such a run pass
//! unasked, and frees one that is parked already at the next thing it hears.
//!
//! The log is judged with what has just come in it. So a step under way that
//! is of another kind parks nothing where the first thing the run hears under
//! the new document is how that step ended.
//!
//! Not judged is all else that a hash covers: a changed prompt, tool or
//! function, another input or `retry` of a step, a step put in before one that
//! is done. The run goes on with the new code. Where that is not what you
//! want, look at what [`WorkflowDocument::changes`] tells and hold the
//! version before as `previous`. The TypeScript SDK does the same, by the
//! same rules (`sdk.workflow.changed`).
//!
//! # The order of keys
//!
//! What a step takes from the log, an answer or a literal is written on with
//! its keys in the order they came in, as a TypeScript worker writes it. For
//! that this crate turns on `serde_json`'s feature `preserve_order`, and cargo
//! turns it on for every crate of a program that depends on this one: a
//! `serde_json::Map` keeps the order of insertion, and its `remove` moves the
//! last key to the place of the one removed, where `shift_remove` does not.
//! A value of your own types is written with its keys sorted, so that a
//! `HashMap` is the same each time.

mod address;
mod decide;
mod finite;
mod function;
#[doc(hidden)]
pub mod make;
mod registry;
mod select;
mod shapes;

use std::fmt;
use std::sync::Arc;

use corbits_core_document::engine::{
    hint, item_of, racer_ids, split_path, step_field, Flow, Segment,
};
pub use corbits_core_document::{
    Address, Change, ChangeKind, Due, InvalidDocument, Need, NeedKind, Placement, Problem, Retry,
    Selector, Step, StepKind, WorkflowDocument,
};

pub use corbits_core_derive::include_workflow_document;
pub use function::{FunctionLibrary, PureFn, Turn};
pub use make::{
    accepts, call_op, compute, first_of, list, loop_while, map, object, race, receive, run, send,
    tool, wait, wait_until, Among, DocumentBuilder, FunctionName, Later, ListOf, Looped, NamesPure,
    NewStep, Object, Raced, StepRef, TextOf, Unknown,
};
pub use registry::Registry;

#[doc(inline)]
pub use crate::{call, later};

use crate::director::{Cause, Command, Director, DirectorError};
use crate::modules::Module;
use crate::state::RunState;
use crate::tool::Tool;
use crate::workflow::Misfit;
use registry::{Bound, Child};

/// The code a run fails with when a person says that it may not go on under a
/// document that changed, or for a step under way that nothing can settle
/// there, being of another kind. The gate a person is asked at is
/// `workflow-changed-<k>`, `k` how many times the run's version has changed,
/// the changes nobody was asked about too.
pub const CHANGED: &str = "workflow-changed";

/// What the id of that gate begins with.
pub(crate) const GATE: &str = "workflow-changed-";

/// A [`WorkflowDocument`] with what its names mean: a [`Director`] like any
/// other, made by [`Registry::load`].
#[derive(Clone)]
pub struct LoadedDocument {
    document: WorkflowDocument,
    bound: Bound,
    hash: String,
    directors: Vec<Arc<dyn Director>>,
    tools: Vec<Tool>,
    takes_over: Vec<String>,
}

impl fmt::Debug for LoadedDocument {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "LoadedDocument({}@{})", self.document.id(), self.hash)
    }
}

impl LoadedDocument {
    fn new(document: WorkflowDocument, bound: Bound) -> Self {
        let directors = bound.directors.iter().filter_map(|(_, child)| match child {
            Child::Held(director) => Some(director.clone()),
            Child::Elsewhere(_) => None,
        });
        Self {
            hash: bound.hash(&document),
            directors: directors.collect(),
            tools: bound.tools(),
            document,
            bound,
            takes_over: Vec::new(),
        }
    }

    /// The document it was loaded from.
    pub fn document(&self) -> &WorkflowDocument {
        &self.document
    }

    /// Takes over the runs under way of these versions, by their hashes,
    /// without asking, though they did a step that is gone here or are in one
    /// of another kind: you have seen that their steps go on into these. A run
    /// that did neither goes on unasked as it is.
    ///
    /// This is no part of the document's hash. So when a run was parked, load
    /// the very same document again, name the hash the run was under before,
    /// and serve that: the run goes on at the next thing it hears.
    #[must_use]
    pub fn takes_over<H: Into<String>>(mut self, hashes: impl IntoIterator<Item = H>) -> Self {
        self.takes_over.extend(hashes.into_iter().map(Into::into));
        self
    }

    fn takes(&self, hash: &str) -> bool {
        self.takes_over.iter().any(|one| one == hash)
    }
}

impl Director for LoadedDocument {
    fn director_ref(&self) -> &str {
        self.document.id()
    }

    fn hash(&self) -> &str {
        &self.hash
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.directors
    }

    fn tools(&self) -> &[Tool] {
        &self.tools
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.bound.modules
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        decide::decide(self, state, cause)
    }

    /// It looks at the log as it stands: a step under way that is of another
    /// kind here may end before this version meets it.
    fn fits(&self, state: &RunState) -> Result<(), Misfit> {
        decide::fits(self, state)
    }
}
