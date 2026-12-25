//! Workflow documents made by Rust code: what [`DocumentBuilder`] is told.
//! The names a program says are re-exported by [`document`](super); those
//! met only as bounds are in [`accepts`].

#![allow(
    clippy::needless_pass_by_value,
    reason = "a call takes `&order.id`, `\"text\"` and a value alike"
)]

mod builder;
mod finite;
mod later;
mod names;
mod step;

pub use builder::DocumentBuilder;
pub use later::{first_of, list, object, Later, Looped, Object, Raced, StepRef, TextOf, Unknown};
pub use names::{Among, FunctionName, NamesPure};
pub use step::{
    call_op, compute, loop_while, map, race, receive, run, send, tool, wait, wait_until, ListOf,
    NewStep,
};

/// What the functions here accept. Each is met as a bound, is implemented for
/// the types its text names, and is sealed: a program implements none.
pub mod accepts {
    pub use super::later::{Decides, Given, Reads, Told};
    pub use super::names::{
        Answering, NamesDirector, NamesFunction, NamesInput, NamesOp, NamesPool, NamesTool,
    };
    pub use super::step::kind::{Ends, Maps, Pooled, Races, Retries};
    pub use super::step::NamesStep;
}

/// What the macros write calls of. No part of the API.
#[doc(hidden)]
#[allow(missing_docs)]
pub mod written {
    pub use super::later::{Fields, Place};
    pub use super::step::kind;

    use serde_json::Value;

    use super::accepts;
    use super::later::{Later, Read, Told, Unknown};
    use super::step::NewStep;
    use crate::arguments::Arguments;

    /// Never called: it says as what type a value is read.
    pub fn is<T, S: accepts::Reads<T> + ?Sized>(_: &S) -> T {
        unreachable!("only its type is asked")
    }

    /// As `is`, of an object written in another.
    pub fn of<T>(_: &Later<T>) -> T {
        unreachable!("only its type is asked")
    }

    pub fn given<S: accepts::Given + ?Sized>(value: &S) -> Read {
        value.given()
    }

    pub fn list_of(items: Vec<Read>) -> Read {
        Read::of("list", items)
    }

    /// The object of a struct's fields. `_` is what the compiler checks.
    pub fn filled<T: Fields>(_: impl FnOnce() -> T, fields: Vec<(&str, Read)>) -> Later<T> {
        let mut all = Read::new(Value::Null);
        let mut held = serde_json::Map::new();
        for (field, value) in fields {
            held.insert(T::json_name(field).into(), all.take(value));
        }
        all.selector = serde_json::json!({ "object": held });
        Later::made(all)
    }

    pub fn call<A: Arguments>(arguments: &Later<A>) -> NewStep<<A::Output as Told>::Read>
    where
        A::Output: Told,
    {
        NewStep::<_, Unknown, kind::ToolStep>::new("tool", A::NAME.into()).input(arguments)
    }

    pub fn plain<S: accepts::Given>(value: &S) -> Later<S::Value> {
        Later::made(value.given())
    }
}
