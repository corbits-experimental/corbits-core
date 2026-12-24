//! A tool as the type of its arguments.

use std::error::Error;
use std::marker::PhantomData;

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::names::ToolName;
use crate::shaped::Shaped;
use crate::tool::ToolOutput;

/// The arguments of one tool: a type that says which. A value of it is the
/// whole call, `run.call(Charge { cents: 40 })`.
///
/// [`#[tool]`](macro@crate::tool) writes one from a function. By hand it is
///
/// ```
/// use corbits_core::{Arguments, On, Shaped};
/// use serde::{Deserialize, Serialize};
/// # #[derive(Serialize, Deserialize)] struct Payment;
///
/// #[derive(Serialize, Deserialize, Shaped)]
/// struct Charge { cents: u32 }
///
/// impl Arguments for Charge {
///     type Output = Payment;
///     const NAME: &'static str = "charge";
/// }
///
/// // and a name that is mistyped in a pattern does not compile:
/// # fn told(on: On<'_>) {
/// match on {
///     On::ToolReply(Charge::NAME, reply) => drop(reply.read(Charge::TOOL)),
///     _ => {}
/// }
/// # }
/// ```
#[diagnostic::on_unimplemented(
    message = "`{Self}` is not the arguments of a tool",
    note = "put `#[tool]` on the tool's function, or `impl Arguments` for the struct it takes"
)]
pub trait Arguments: Serialize + DeserializeOwned + Shaped + Sized + 'static {
    /// What the tool answers.
    type Output;

    /// The tool's name, which a pattern may hold.
    const NAME: &'static str;

    /// The tool's name, with its types.
    const TOOL: ToolName<Self, Self::Output> = ToolName::new(Self::NAME);
}

/// What a tool's function answers, read off its return type.
#[doc(hidden)]
#[diagnostic::on_unimplemented(
    message = "`{Self}` is no `Result` a tool can answer",
    note = "a tool's function answers `Result<Output, Error>`, or a plain value when it cannot fail"
)]
pub trait Answers {
    type Output;
    type Error;
}

impl<T, E> Answers for Result<T, E> {
    type Output = T;
    type Error = E;
}

/// Why a tool may fail.
#[doc(hidden)]
#[diagnostic::on_unimplemented(
    message = "a tool cannot fail with `{Self}`",
    note = "it may with any `Error` that is `Send`, `Sync` and `'static`, with a `String` or a `&str`"
)]
pub trait Fails {}

impl<E: Into<Box<dyn Error + Send + Sync>>> Fails for E {}

/// Compiles for what a tool may answer, and fail with.
#[doc(hidden)]
pub const fn told<T: ToolOutput, E: Fails>() {}

/// Compiles for what a tool may be sent.
#[doc(hidden)]
pub const fn sent<T: Serialize + DeserializeOwned>() {}

/// Compiles for what a `#[with]` argument may be: each call is given a clone,
/// on whatever thread it runs.
#[doc(hidden)]
pub const fn with<T: Clone + Send + Sync + 'static>() {}

/// Whether a type is a `Result` whatever it is called: the constant of its
/// own is found before the trait's.
#[doc(hidden)]
#[derive(Debug)]
pub struct Probe<T>(PhantomData<T>);

impl<T, E> Probe<Result<T, E>> {
    pub const IS_RESULT: bool = true;
}

#[doc(hidden)]
pub trait NoResult {
    const IS_RESULT: bool = false;
}

impl<T> NoResult for Probe<T> {}
