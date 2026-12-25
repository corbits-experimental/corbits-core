//! A director written as an ordinary async function.
//!
//! ```
//! use corbits_core::{tool, Failure, Flow, Workflow};
//!
//! /// Sets the goods aside.
//! #[tool]
//! async fn reserve(sku: String) -> Result<(), Failure> { Ok(()) }
//!
//! /// Puts them back.
//! #[tool]
//! async fn release(sku: String) -> Result<(), Failure> { Ok(()) }
//!
//! /// Sends them, and answers the parcel's number.
//! #[tool]
//! async fn ship(sku: String) -> Result<String, Failure> { Ok("P-1".into()) }
//!
//! async fn order(flow: Flow, sku: String) -> Result<String, Failure> {
//!     let undo = |_| release { sku: sku.clone() };
//!     flow.call(reserve { sku: sku.clone() }).undo(undo).await?;
//!     flow.call(ship { sku }).await
//! }
//!
//! let shop = Workflow::new("shop/order", "1", order)
//!     .tools([reserve::tool(), release::tool(), ship::tool()]);
//! ```
//!
//! Each await of something of the [`Flow`]'s is a step of the run. The
//! function is kept where it stands from one decision to the next, for the
//! last 64 runs of a workflow and up to five minutes, which its log does not
//! tell. Any other time, and in another process, it is run from its start,
//! and an await the log has the answer to gives that answer at once. So what
//! the function does must follow from its input and its awaits alone: no
//! clock but [`Flow::now`], no random number, no global it reads, no I/O.
//! What it does besides, a tool does. What it holds may be dropped on any
//! thread, minutes after its run last went on: a step a guard's `drop` asks
//! for is never done.
//!
//! Steps are awaited at once with `join!`, [`race`], [`first`], [`at_most`]
//! or what else drives futures, but a channel or a lock between them is a
//! wait the log knows nothing of, and fails the run as `not-a-step`.
//! `tokio::select!` picks its first branch at random unless it begins with
//! `biased;`, so it always does here, and `futures::select!` is
//! `select_biased!`.
//!
//! What fails a workflow is a [`Failure`]. `?` hands on that of a step, and
//! makes one of a JSON error, `invalid-json`. Any other error is given a code
//! that says what failed:
//!
//! ```
//! # use corbits_core::{Failure, Flow};
//! async fn total(flow: Flow, (): ()) -> Result<u32, Failure> {
//!     let prices: Vec<String> = serde_json::from_str(&flow.message().await?)?;
//!     let prices = prices.iter().map(|price| price.parse::<u32>());
//!     let total = prices.sum::<Result<u32, _>>();
//!     total.map_err(|why| Failure::caused_by("no-price", &why))
//! }
//! ```
//!
//! A step that nothing the workflow was given could do is never begun, and
//! fails where it is awaited: as [`not-carried`](NOT_CARRIED) or, where a
//! module does not take what its op is handed, as
//! [`invalid-arguments`](INVALID_ARGUMENTS). So does one with an undo of which
//! that is so. It is so of new steps alone: one the log of the run holds is
//! the function's own under whatever code is deployed, and gives what it gave.
//!
//! # Ending one
//!
//! A run whose function failed undoes what it did, by the
//! [undo](Step::undo) each step was given. One that goes on without a step has
//! it undone by itself, with [`Flow::undo`]. [`Run::stop`](crate::Run::stop)
//! ends a run from outside in the same good order. A cancel ends it at once
//! and undoes nothing. What is then left to do by hand, [`Reading`] says, for
//! a run in a log of any language's SDK, with none of its code.
//!
//! # Changing a workflow
//!
//! Runs under way go on with the code that is deployed. Raise the version
//! when what the function awaits changes, or what it hands a step, and keep
//! the old function for the runs of it:
//!
//! ```
//! # use corbits_core::{Failure, Flow, LocalRuntime, Workflow};
//! # async fn order(_: Flow, (): ()) -> Result<(), Failure> { Ok(()) }
//! # async fn order_v1(_: Flow, (): ()) -> Result<(), Failure> { Ok(()) }
//! let runtime = LocalRuntime::builder()
//!     .director(Workflow::new("shop/order", "2", order))
//!     .previous(Workflow::new("shop/order", "1", order_v1))
//!     .build()?;
//! # Ok::<(), corbits_core::BuildError>(())
//! ```
//!
//! What may change under a live run without that: how often a step is tried
//! and for how long, the words of a prompt or a gate's request, and the
//! length of a sleep. A step under way keeps what the log has of it, its undo
//! too, and one that began goes on in code without the module or the child it
//! took. A new attempt or an undo that comes due there fails as `not-carried`,
//! and is tried again as its step says. A new step that needs what is gone is
//! refused where it is asked for. So is one the function once asked for and
//! dropped before it waited for anything, of which the log has nothing: a
//! function that then goes another way than it did is parked, as below.
//! [`Workflow::fits`] holds the saved logs of live runs against new code, for
//! a test to run before it is deployed.
//!
//! A run whose code no longer does what its log says is not guessed at. It
//! is [parked at a gate](is_parked_at) whose request says what differs, and
//! nothing of the function's is called or undone. A
//! [`LocalRuntime`](crate::LocalRuntime) and a [`Worker`](crate::Worker) tell
//! their `on_problem`. Deploy both functions as above, and the run goes back
//! to the version it last went on under by itself, at the next thing that
//! comes for it: a message, a timer, or the approval of the gate, which has
//! that at once. What it was sent meanwhile is kept. So it is though several
//! versions parked it in turn. Of workers, each that may be given the run has
//! to hold that version: one that does not parks it again.
//!
//! One whose version was not raised has none to go back to. Put the function
//! it began with back under that version, the new one under another, and
//! approve the gate. Or deny the gate, and what the run did is undone. An
//! answer that does neither leaves it open.
//!
//! A run's log is of the protocol's own format, durable functions, so one
//! begun by the SDK of another language can be taken over by a workflow of
//! the same ref that asks for the same steps, and back.

mod book;
mod carried;
mod changed;
mod decide;
mod defaults;
mod early;
mod end;
mod flow;
mod format;
mod gave;
mod group;
mod hear;
mod host;
mod ids;
mod keeper;
mod known;
mod perform;
mod reading;
mod record;
mod refused;
mod replay;
mod spot;
mod step;
mod steps;
mod undo;

use std::fmt;
use std::future::{ready, Future};
use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::json;

use crate::director::{Cause, Command, Director, DirectorError};
use crate::event::shapes::InferenceSourceRef;
use crate::event::Failure;
use crate::hex;
use crate::json::jcs;
use crate::modules::Module;
use crate::sha256::sha256;
use crate::state::RunState;
use crate::tool::Tool;
use crate::values::written;

pub use crate::misfit::{Asked, Misfit, Problem, Why};
pub use crate::names::{DirectorName, SignalName};
#[doc(hidden)]
pub use crate::parked::went_on_under;
pub use crate::values::DENIED;
pub(crate) use carried::{not_carried_undo, undo_tool, undo_tool_of_call};
pub use carried::{INVALID_ARGUMENTS, NOT_CARRIED};
pub(crate) use end::NOT_UNDONE;
pub use flow::Flow;
pub use format::{is_parked_at, module, Stop, CHANGED, STOP};
pub(crate) use format::{step_name, undo_id};
pub use group::{at_most, first, race, try_at_most, AtMost, Either, First, TryAtMost};
pub use reading::{Phase, Reading};
pub use step::{Acts, Step, StepHandle, Sure, Waits};
pub use undo::{Given, Undoing};

type Function = dyn Fn(Flow, &RunState) -> replay::Body + Send + Sync;

/// A director made of an async function: see [the module](self).
#[derive(Clone)]
pub struct Workflow {
    parts: Arc<Parts>,
    /// Beside the parts, which every function kept in it holds.
    keeper: Arc<keeper::Keeper>,
}

#[derive(Clone)]
struct Parts {
    id: String,
    version: String,
    hash: String,
    source: InferenceSourceRef,
    tools: Vec<Tool>,
    children: Vec<Arc<dyn Director>>,
    modules: Vec<Arc<dyn Module>>,
    function: Arc<Function>,
}

impl fmt::Debug for Workflow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Workflow({}@{})", self.parts.id, self.parts.version)
    }
}

impl Workflow {
    /// A workflow runs are started of as `id`: lowercase letters, digits,
    /// `-` and `/`.
    ///
    /// A version is what you say it is. Raise it when the function awaits
    /// something else, or hands a step something else, and keep the last one
    /// as a previous director for as long as runs of it are under way.
    /// Nothing else notices: a tool may be described anew, or take another
    /// argument, under the same version. The [hash](Director::hash) is of
    /// the id, the version, and the names and versions of the modules, so two
    /// codes of one version are one to whoever holds them.
    ///
    /// The function's future must be `Send`, as one a task of tokio's runs:
    /// a run under way keeps it from one decision to the next, whatever
    /// thread makes that. What is held across an `.await` decides: an `Rc`, a
    /// `RefCell`'s borrow or a `std` lock's guard is not `Send`, and the
    /// compiler says of it, with the place,
    ///
    /// ```text
    /// error: future cannot be sent between threads safely
    ///   | let workflow = Workflow::new("shop/order", "1", order);
    ///   |                ^^^^^^^^^^^^^ future returned by `order` is not `Send`
    /// note: future is not `Send` as this value is used across an await
    ///   | let seen = Rc::new(1);
    ///   |     ---- has type `Rc<i32>` which is not `Send`
    ///   | flow.message().await?;
    ///   |                ^^^^^ await occurs here, with `seen` maybe used later
    /// ```
    ///
    /// Use an `Arc` for an `Rc` and a `Mutex` for a `RefCell`, and drop a guard
    /// before the `.await`. This does not compile:
    ///
    /// ```compile_fail
    /// # use corbits_core::{Failure, Flow, Workflow};
    /// # use std::rc::Rc;
    /// async fn order(flow: Flow, (): ()) -> Result<i32, Failure> {
    ///     let seen = Rc::new(1);
    ///     flow.message().await?;
    ///     Ok(*seen)
    /// }
    /// let workflow = Workflow::new("shop/order", "1", order);
    /// ```
    ///
    /// The id may be a [`DirectorName`]. Whether its types are those
    /// of the function is not checked here.
    pub fn new<I, O, F, Fut>(id: impl Into<String>, version: impl Into<String>, function: F) -> Self
    where
        I: DeserializeOwned,
        O: Serialize,
        F: Fn(Flow, I) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<O, Failure>> + Send + 'static,
    {
        let function = move |flow: Flow, state: &RunState| -> replay::Body {
            let input = match state.input() {
                Ok(input) => input,
                Err(why) => {
                    let why = Failure::new("invalid-input", why.to_string());
                    return Box::pin(ready(Err(why)));
                }
            };
            let body = function(flow, input);
            Box::pin(async move {
                let output = body.await?;
                written("the workflow's output", &output)
                    .map_err(|why| Failure::new("invalid-output", why.to_string()))
            })
        };
        let parts = Parts {
            id: id.into(),
            version: version.into(),
            hash: String::new(),
            source: "default".into(),
            tools: Vec::new(),
            children: Vec::new(),
            modules: vec![module()],
            function: Arc::new(function),
        };
        let workflow = Self {
            parts: Arc::new(parts),
            keeper: Arc::default(),
        };
        workflow.with(|_| ())
    }

    fn with(mut self, set: impl FnOnce(&mut Parts)) -> Self {
        // It is another, and goes on with no function of the one before.
        self.keeper = Arc::default();
        let parts = Arc::make_mut(&mut self.parts);
        set(parts);
        // The function cannot be read, so a hash of what can be would tell
        // what does not matter, such as a tool's words, and not what does.
        let modules = parts.modules.iter().map(|module| {
            let spec = module.spec();
            json!([spec.name(), spec.version()])
        });
        let of = json!({
            "id": parts.id,
            "version": parts.version,
            "modules": modules.collect::<Vec<_>>(),
        });
        parts.hash = hex::encode(&sha256(jcs(&of).as_bytes()));
        self
    }

    /// Carries a tool, which the function calls by its name.
    #[must_use]
    pub fn tool(self, tool: Tool) -> Self {
        self.tools([tool])
    }

    /// Carries these tools.
    #[must_use]
    pub fn tools(self, tools: impl IntoIterator<Item = Tool>) -> Self {
        self.with(|parts| parts.tools.extend(tools))
    }

    /// Holds a director the function starts runs of, by a [`DirectorName`] that
    /// is its ref.
    #[must_use]
    pub fn child(self, director: impl Director + 'static) -> Self {
        self.with(|parts| parts.children.push(Arc::new(director)))
    }

    /// Declares a module, whose ops the function calls.
    #[must_use]
    pub fn module(self, module: Arc<dyn Module>) -> Self {
        self.with(|parts| parts.modules.push(module))
    }

    /// Which source, and which model, [`Flow::prompt`] asks. Whoever runs the
    /// workflow is given what answers for it, by `.inference(..)`.
    #[must_use]
    pub fn source(self, source: impl Into<InferenceSourceRef>) -> Self {
        let source = source.into();
        self.with(|parts| parts.source = source)
    }
}

impl Director for Workflow {
    fn director_ref(&self) -> &str {
        &self.parts.id
    }

    fn hash(&self) -> &str {
        &self.parts.hash
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.parts.children
    }

    fn tools(&self) -> &[Tool] {
        &self.parts.tools
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.parts.modules
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        self.decided(state, cause)
    }

    fn fits(&self, state: &RunState) -> Result<(), Misfit> {
        Workflow::fits(self, state)
    }

    fn forget_runs(&self) {
        self.keeper.forget();
    }
}
