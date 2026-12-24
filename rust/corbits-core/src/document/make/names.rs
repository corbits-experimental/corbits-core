//! How a step is told what it calls: by a name that knows its types, or by
//! text, which knows none.

use std::fmt;
use std::marker::PhantomData;

use serde_json::{json, Value};

use super::later::{Given, Later, Read, StepRef, Told, Unknown};
use crate::modules::{InputName, OpName};
use crate::names::{DirectorName, ToolName};
use crate::sealed::Seal;

/// A pure function of a registry by name, with what it takes and what it
/// answers. A `while` and a `carry` take a [`Turn`](crate::document::Turn),
/// a `where` a pair: what came, and what its step reads.
///
/// ```
/// use corbits_core::document::{FunctionName, Turn};
/// const TOO_LONG: FunctionName<Turn<String>, bool> = FunctionName::new("too-long");
/// ```
pub struct FunctionName<I, O> {
    name: &'static str,
    of: PhantomData<fn(&I) -> O>,
}

impl<I, O> Clone for FunctionName<I, O> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<I, O> Copy for FunctionName<I, O> {}
impl<I, O> fmt::Debug for FunctionName<I, O> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "FunctionName({})", self.name)
    }
}
impl<I, O> FunctionName<I, O> {
    /// The name, for the types annotated.
    pub const fn new(name: &'static str) -> Self {
        let of = PhantomData;
        Self { name, of }
    }

    /// The name alone.
    pub const fn as_str(self) -> &'static str {
        self.name
    }
}

/// What a registry holds a pure function under: a [`FunctionName`], which the
/// function must fit, or text, which any does. Sealed: these are all there
/// are.
#[diagnostic::on_unimplemented(
    message = "`{Self}` names no function that takes `{Args}` and answers `{O}`",
    label = "a `FunctionName` of what the function takes and answers, or its name as text",
    note = "of a function of two arguments, for a `where`, it is a `FunctionName<(A, B), O>`"
)]
pub trait NamesPure<Args, O> {
    #[doc(hidden)]
    fn name(self, _: Seal) -> String;
}

impl<A, O> NamesPure<(A,), O> for FunctionName<A, O> {
    fn name(self, _: Seal) -> String {
        self.name.into()
    }
}
impl<A, B, O> NamesPure<(A, B), O> for FunctionName<(A, B), O> {
    fn name(self, _: Seal) -> String {
        self.name.into()
    }
}
impl<Args, O> NamesPure<Args, O> for &str {
    fn name(self, _: Seal) -> String {
        self.into()
    }
}
impl<Args, O> NamesPure<Args, O> for &String {
    fn name(self, _: Seal) -> String {
        self.clone()
    }
}
impl<Args, O> NamesPure<Args, O> for String {
    fn name(self, _: Seal) -> String {
        self
    }
}

macro_rules! named {
    ($(#[$doc:meta])* $of:ident, $typed:ident<$i:ident, $o:ident> => $gives:ty, ($($bound:tt)*)) => {
        $(#[$doc])*
        pub trait $of {
            /// What it takes.
            type Input;
            /// What a document reads of what it gives.
            type Output;
            #[doc(hidden)]
            fn name(&self) -> String;
        }
        impl<$i, $o: $($bound)*> $of for $typed<$i, $o> {
            type Input = $i;
            type Output = $gives;
            fn name(&self) -> String {
                $typed::to_owned_name(*self)
            }
        }
        named!(text $of: &str, String, &String, &&str);
    };
    (text $of:ident: $($text:ty),+) => {$(
        impl $of for $text {
            type Input = Unknown;
            type Output = Unknown;
            fn name(&self) -> String {
                self.to_string()
            }
        }
    )+};
}

trait OwnedName {
    fn to_owned_name(self) -> String;
}
impl<I, O> OwnedName for ToolName<I, O> {
    fn to_owned_name(self) -> String {
        self.as_str().into()
    }
}
impl<I, O> OwnedName for OpName<I, O> {
    fn to_owned_name(self) -> String {
        self.to_string()
    }
}
impl<I, O> OwnedName for FunctionName<I, O> {
    fn to_owned_name(self) -> String {
        self.as_str().into()
    }
}

named! {
    /// A tool by its name: `charge::TOOL`, or text. Sealed.
    #[diagnostic::on_unimplemented(
        message = "`{Self}` names no tool",
        note = "give a `ToolName`, as `charge::TOOL` is, or its name as text; a call with its arguments is `call!(charge {{ .. }})`"
    )]
    NamesTool, ToolName<I, O> => O::Read, (Told)
}
named! {
    /// A module's op by its name: an `OpName`, or `"payments:charge"`. Sealed.
    #[diagnostic::on_unimplemented(
        message = "`{Self}` names no op",
        note = "give an `OpName`, or `\"module:op\"`; a tool's call is `call!(charge {{ .. }})`"
    )]
    NamesOp, OpName<I, O> => O, (Sized)
}
named! {
    /// A pure function by its name: a [`FunctionName`], or text. Sealed.
    #[diagnostic::on_unimplemented(
        message = "`{Self}` names no function",
        note = "give a `FunctionName`, or the name it has in the registry as text"
    )]
    NamesFunction, FunctionName<I, O> => O, (Sized)
}

/// A module's input by its name: an `InputName`, or `"payments:settled"`.
/// Sealed.
#[diagnostic::on_unimplemented(
    message = "`{Self}` names no input of a module",
    note = "give an `InputName`, or `\"module:input\"`"
)]
pub trait NamesInput {
    /// What it says.
    type Output;
    #[doc(hidden)]
    fn name(&self) -> String;
}
impl<T> NamesInput for InputName<T> {
    type Output = T;
    fn name(&self) -> String {
        self.to_string()
    }
}
macro_rules! text_input {
    ($($text:ty),+) => {$(impl NamesInput for $text {
        type Output = Unknown;
        fn name(&self) -> String {
            self.to_string()
        }
    })+};
}
text_input!(&str, String, &String);

/// A function that answers an `O`, by a [`FunctionName`] or by text, which
/// is not asked. Sealed.
#[diagnostic::on_unimplemented(
    message = "a function that answers `{O}` is named here, and this is `{Self}`",
    note = "give a `FunctionName<_, {O}>`, or its name as text"
)]
pub trait Answering<O> {
    #[doc(hidden)]
    fn name(&self) -> String;
}
impl<I, O: Told> Answering<O> for FunctionName<I, O> {
    fn name(&self) -> String {
        self.as_str().into()
    }
}
impl<I, O> Answering<Unknown> for FunctionName<I, O> {
    fn name(&self) -> String {
        self.as_str().into()
    }
}
macro_rules! text_function {
    ($($text:ty),+) => {$(impl<O> Answering<O> for $text {
        fn name(&self) -> String {
            self.to_string()
        }
    })+};
}
text_function!(&str, String, &String);

/// A name that is read as the step starts, and may be one of these alone:
/// what [`Later::among`] gives.
#[derive(Clone, Debug)]
#[must_use = "it is handed to `run`, `loop_while` or `pool`"]
pub struct Among {
    read: Read,
    names: Vec<String>,
}

impl Later<String> {
    /// The director or the pool it names as the step starts, which must be one
    /// of these: `run(order.agent.among(["billing", "repairs"]))`. Read
    /// without them, it may be any.
    pub fn among<N: Into<String>>(&self, names: impl IntoIterator<Item = N>) -> Among {
        let names = names.into_iter().map(Into::into).collect();
        Among {
            read: self.given(),
            names,
        }
    }
}

/// A director a `run` and a `loop` start: a `DirectorName`, which knows its
/// types, a ref as text, or one that is read as the step starts. Sealed.
#[diagnostic::on_unimplemented(
    message = "`{Self}` names no director",
    note = "give a `DirectorName`, its ref as text, or a `Later<String>` that reads one"
)]
pub trait NamesDirector {
    /// What it takes.
    type Input;
    /// What it gives.
    type Output;
    #[doc(hidden)]
    fn director(&self) -> Read;
}

/// A pool: its name, or one that is read as the step starts. Sealed.
#[diagnostic::on_unimplemented(
    message = "`{Self}` names no pool",
    note = "give its name as text, or a `Later<String>` that reads one"
)]
pub trait NamesPool {
    #[doc(hidden)]
    fn pool(&self) -> (Read, Option<Vec<String>>);
}

impl<I, O> NamesDirector for DirectorName<I, O> {
    type Input = I;
    type Output = O;
    fn director(&self) -> Read {
        Read::new(self.as_str().into())
    }
}
macro_rules! addresses {
    ($(($of:ty) $self:ident => $address:expr),+ $(,)?) => {$(
        impl NamesDirector for $of {
            type Input = Unknown;
            type Output = Unknown;
            fn director(&self) -> Read {
                let (mut read, names) = self.pool();
                if read.selector.is_object() {
                    read.selector = match &names {
                        Some(names) => json!({ "ref": read.selector, "refs": names }),
                        None => json!({ "ref": read.selector }),
                    };
                }
                read
            }
        }
        impl NamesPool for $of {
            fn pool(&self) -> (Read, Option<Vec<String>>) {
                let $self = self;
                $address
            }
        }
    )+};
}
addresses!(
    (&str) it => (Read::new(Value::from(*it)), None),
    (String) it => (Read::new(Value::from(it.as_str())), None),
    (&String) it => (Read::new(Value::from(it.as_str())), None),
    (Later<String>) it => (it.given(), None),
    (&Later<String>) it => (it.given(), None),
    (StepRef<String>) it => (it.given(), None),
    (&StepRef<String>) it => (it.given(), None),
    (Later<Unknown>) it => (it.given(), None),
    (&Later<Unknown>) it => (it.given(), None),
    (Among) it => (it.read.clone(), Some(it.names.clone())),
);
