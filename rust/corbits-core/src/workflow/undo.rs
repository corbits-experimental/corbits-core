//! What takes a step's effect back, which the log keeps as data: a step with
//! a place left for what the one it undoes gives.

use std::borrow::Cow;
use std::cell::Cell;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::ser::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use super::format::{Record, What};
use super::refused::{given, refused};
use super::step::Step;
use super::Flow;
use crate::arguments::Arguments;
use crate::event::Failure;
use crate::modules::Shape;
use crate::sealed::Seal;
use crate::shaped::Shaped;

/// Stands in an undo's arguments for the output until that is known. No text
/// a person or a model writes holds it.
const LATER: &str = "\u{0}corbits:what-the-step-gave\u{0}";

thread_local! {
    /// The undo now being written, 0 when none is: it alone has a place for
    /// what its step gives. By number, for one kept from the closure of
    /// another step would pass for this one's.
    static WRITTEN: Cell<u64> = const { Cell::new(0) };
}

/// What the step gave that a tool, an op or a child takes back: the type of
/// the argument an [undo](Step::undo) hands on.
///
/// ```
/// use corbits_core::workflow::Given;
/// use corbits_core::{tool, Failure};
///
/// /// Pays an order back, by its receipt where there is one.
/// #[tool]
/// async fn refund(order: String, receipt: Given<String>) -> Result<(), Failure> {
///     match receipt.known() {
///         Some(receipt) => println!("paid back {receipt}"),
///         None => println!("looked for a charge of {order}"),
///     }
///     Ok(())
/// }
/// ```
///
/// It may be unknown: a call that timed out, or whose process died, is undone
/// though it gave nothing to say. In JSON and in a [shape](Shaped) it is what
/// an `Option` is.
#[derive(Clone, PartialEq, Eq)]
pub struct Given<T>(Held<T>);

#[derive(Clone, PartialEq, Eq)]
enum Held<T> {
    Known(T),
    Unknown,
    /// In the closure of the undo of this number.
    Later(u64),
}

impl<T> Given<T> {
    /// What the step gave, for whoever takes it back: `None` when nobody
    /// knows.
    ///
    /// # Panics
    ///
    /// In the closure of an [undo](Step::undo), which is run before the step
    /// is made: hand it whole to one argument there, and take it apart in the
    /// tool. The workflow then fails as `threw`.
    #[track_caller]
    pub fn known(self) -> Option<T> {
        match self.0 {
            Held::Known(gave) => Some(gave),
            Held::Unknown => None,
            Held::Later(_) => panic!(
                "an undo is written down before its step is made, so what the step gave is not \
                 known here: hand it whole to one argument, and take it apart in the tool"
            ),
        }
    }
}

/// Of a step nobody knows the end of.
impl<T> Default for Given<T> {
    fn default() -> Self {
        Self(Held::Unknown)
    }
}

impl<T> From<T> for Given<T> {
    fn from(gave: T) -> Self {
        Self(Held::Known(gave))
    }
}

impl<T: fmt::Debug> fmt::Debug for Given<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.0 {
            Held::Known(gave) => f.debug_tuple("Given").field(gave).finish(),
            Held::Unknown => f.write_str("Given(unknown)"),
            // Whoever puts it in a text is found out by this.
            Held::Later(_) => write!(f, "Given({LATER})"),
        }
    }
}

impl<T: Serialize> Serialize for Given<T> {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        match &self.0 {
            Held::Known(gave) => to.serialize_some(gave),
            Held::Unknown => to.serialize_none(),
            Held::Later(undo) if *undo == WRITTEN.get() => to.serialize_str(LATER),
            Held::Later(_) => Err(S::Error::custom(
                "what a step gave is handed to its undo alone: await the step to have it here",
            )),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Given<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let gave = Option::deserialize(from)?;
        Ok(Self(gave.map_or(Held::Unknown, Held::Known)))
    }
}

impl<T: Shaped> Shaped for Given<T> {
    const OPTIONAL: bool = true;

    fn shape() -> Shape {
        Option::<T>::shape()
    }
}

/// What the closure of an [undo](Step::undo) answers: a tool's arguments, or
/// a step that [acts](super::Acts), such as a call with a
/// [`retry`](Step::retry) of its own, an op or a child.
#[diagnostic::on_unimplemented(
    message = "`{Self}` takes nothing back",
    label = "the closure of an undo answers what is to be done",
    note = "answer a tool's arguments, `|seat| cancel {{ seat }}`, or a step that acts, `|seat| flow.call(cancel {{ seat }}).retry(..)`"
)]
pub trait Undoing {
    #[doc(hidden)]
    fn undoes(self, flow: &Flow, _: Seal) -> Undone;
}

/// A step as the undo of another.
#[doc(hidden)]
#[derive(Debug)]
pub struct Undone(Result<Record, Failure>);

impl<A: Arguments> Undoing for A {
    fn undoes(self, flow: &Flow, _: Seal) -> Undone {
        Undone(flow.call(self).into_undo())
    }
}

impl<U> Undoing for Step<U> {
    fn undoes(self, _: &Flow, _: Seal) -> Undone {
        Undone(self.into_undo())
    }
}

/// The undo as the log keeps it.
pub(super) fn written<O, U: Undoing>(
    flow: &Flow,
    undo: impl FnOnce(Given<O>) -> U,
) -> Result<Record, Failure> {
    static UNDOS: AtomicU64 = AtomicU64::new(1);
    /// Puts back the one around it, though the closure panics.
    struct Within(u64);
    impl Drop for Within {
        fn drop(&mut self) {
            WRITTEN.set(self.0);
        }
    }
    let this = UNDOS.fetch_add(1, Ordering::Relaxed);
    let within = Within(WRITTEN.replace(this));
    let undone = undo(Given(Held::Later(this))).undoes(flow, Seal);
    drop(within);
    let mut record = undone.0?;
    record.output_as = take_place(&mut record.what)?;
    Ok(record)
}

/// How often what the step gave stands somewhere in a value.
fn count(value: &Value) -> usize {
    let within = |text: &str| text.matches(LATER).count();
    match value {
        Value::String(text) => within(text),
        Value::Array(all) => all.iter().map(count).sum(),
        Value::Object(all) => all.iter().map(|(key, one)| within(key) + count(one)).sum(),
        _ => 0,
    }
}

/// Takes the place left for the output out of what the undo sends, and names
/// the argument it was left at.
fn take_place(what: &mut What) -> Result<Option<String>, Failure> {
    let with = given(what).map_or(Value::Null, Cow::into_owned);
    let places = count(&with);
    if places == 0 {
        return Ok(None);
    }
    let own = with.as_object().into_iter().flatten();
    let own = own.filter(|(_, value)| *value == LATER);
    let own: Vec<&str> = own.map(|(name, _)| name.as_str()).collect();
    match own[..] {
        [name] if places == 1 => {
            if let Some(with) = object_of(what) {
                with.shift_remove(name);
            }
            Ok(Some(name.into()))
        }
        [name] => Err(refused(format!(
            "an undo is given what its step gave once: as {name}, and here within another \
             argument too"
        ))),
        [] => Err(refused(
            "an undo's log has one place for what its step gave, an argument of its own: hand it \
             over whole, and not within another argument",
        )),
        _ => Err(refused(format!(
            "an undo is given what its step gave once, and here as {}",
            own.join(" and ")
        ))),
    }
}

fn object_of(what: &mut What) -> Option<&mut serde_json::Map<String, Value>> {
    match what {
        What::Call(call) => Some(&mut call.with),
        What::Op(op) => op.with.as_mut()?.as_object_mut(),
        What::Child(child) => child.with.as_mut()?.as_object_mut(),
        _ => None,
    }
}
