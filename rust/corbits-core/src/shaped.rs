//! A type's shape in JSON: what a model is told to send for it, and what a
//! module's events are checked against.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};

use serde_json::{json, Value};

use crate::modules::Shape;

/// The largest whole number a JSON reader holds exactly.
const MOST: i64 = 9_007_199_254_740_991;

/// A type that says what its JSON looks like. Derive it beside
/// `Deserialize`; the doc comments of the type and its fields are what a
/// model reads of them.
///
/// ```
/// use corbits_core::Shaped;
/// use serde::Deserialize;
///
/// /// A place and a day.
/// #[derive(Deserialize, Shaped)]
/// #[serde(rename_all = "camelCase")]
/// struct Ask {
///     /// The city, in English.
///     city: String,
///     days_ahead: Option<u8>,
/// }
///
/// let ask = Ask::shape();
/// assert!(ask.issues(&serde_json::json!({ "city": "Oslo", "daysAhead": 2 })).is_empty());
/// assert_eq!(ask.issues(&serde_json::json!({})), ["city must be a string (was missing)"]);
/// ```
///
/// What a model does next is an enum whose variants hold what each needs:
///
/// ```
/// # use corbits_core::Shaped;
/// # use serde::Deserialize;
/// #[derive(Deserialize, Shaped)]
/// #[serde(tag = "next", rename_all = "lowercase")]
/// enum Next {
///     /// Name a price.
///     Offer { cents: u32, say: String },
///     /// Take theirs.
///     Accept { cents: u32 },
///     Leave,
/// }
///
/// let next = Next::shape();
/// let offer = serde_json::json!({ "next": "offer", "cents": 40 });
/// assert_eq!(next.issues(&offer), ["say must be a string (was missing)"]);
/// ```
#[diagnostic::on_unimplemented(
    message = "`{Self}` does not say its shape in JSON",
    label = "a model must be told what to send for this",
    note = "add `#[derive(Shaped)]` beside `#[derive(Deserialize)]` on `{Self}`"
)]
pub trait Shaped {
    /// Whether a field of the type may be left out, as an `Option` may.
    const OPTIONAL: bool = false;

    /// What the type takes.
    fn shape() -> Shape;
}

/// How deep one derived shape may be in others.
const DEEPEST: usize = 128;

thread_local! {
    static DEPTH: Cell<usize> = const { Cell::new(0) };
}

/// The shape a derive reads off `T`. Types that hold each other would be read
/// without end: this says so, where a stack that overflows says nothing.
#[doc(hidden)]
#[track_caller]
pub fn shape_of<T: ?Sized>(read: impl FnOnce() -> Shape) -> Shape {
    struct Within(usize);
    impl Drop for Within {
        fn drop(&mut self) {
            DEPTH.set(self.0);
        }
    }
    let within = Within(DEPTH.get());
    assert!(
        within.0 < DEEPEST,
        "the shape of {} has no end: it holds itself through another type. \
         Write `impl Shaped` by hand for one of them, with `Shape::any` where the other comes",
        std::any::type_name::<T>()
    );
    DEPTH.set(within.0 + 1);
    read()
}

/// What a variant holds, with the name of the variant in `tag` beside it.
#[doc(hidden)]
#[track_caller]
pub fn tagged(held: &Shape, tag: &str, name: &str) -> Shape {
    held.tagged(tag, name).unwrap_or_else(|| {
        panic!(
            "variant {name} has no place for its tag `{tag}`: what it holds is no object, or has \
             a field of that name. Name its fields, `{{ .. }}`, or put it beside the tag by \
             `#[serde(tag = {tag:?}, content = \"..\")]`"
        )
    })
}

macro_rules! shaped {
    ($($shape:expr => $($ty:ty),+;)+) => {$($(
        impl Shaped for $ty {
            fn shape() -> Shape {
                $shape
            }
        }
    )+)+};
}

shaped! {
    Shape::string() => String;
    Shape::boolean() => bool;
    Shape::number() => f32, f64;
    Shape::null() => ();
    Shape::any() => Value;
}

fn whole(least: i64, most: i64) -> Shape {
    let schema = json!({ "type": "integer", "minimum": least, "maximum": most });
    Shape::checked(schema, move |value| {
        let fits = value.as_i64().is_some_and(|n| (least..=most).contains(&n));
        fits.then_some(())
            .ok_or_else(|| format!("must be an integer from {least} to {most}"))
    })
}

macro_rules! whole {
    ($($ty:ty),+) => {$(
        impl Shaped for $ty {
            fn shape() -> Shape {
                let bound = |n| i64::try_from(n).unwrap_or(MOST).clamp(-MOST, MOST);
                whole(bound(<$ty>::MIN), bound(<$ty>::MAX))
            }
        }
    )+};
}

whole!(u16, u32, u64, usize, i16, i32, i64, isize);

impl Shaped for u8 {
    fn shape() -> Shape {
        whole(0, 255)
    }
}

impl Shaped for i8 {
    fn shape() -> Shape {
        whole(-128, 127)
    }
}

impl<T: Shaped> Shaped for Option<T> {
    const OPTIONAL: bool = true;

    fn shape() -> Shape {
        Shape::any_of([T::shape(), Shape::null()])
    }
}

impl<T: Shaped> Shaped for Vec<T> {
    fn shape() -> Shape {
        Shape::list(T::shape())
    }
}

impl<T: Shaped> Shaped for Box<T> {
    const OPTIONAL: bool = T::OPTIONAL;

    fn shape() -> Shape {
        T::shape()
    }
}

impl<T: Shaped> Shaped for BTreeMap<String, T> {
    fn shape() -> Shape {
        Shape::object().others(T::shape()).shape()
    }
}

impl<T: Shaped, S> Shaped for HashMap<String, T, S> {
    fn shape() -> Shape {
        Shape::object().others(T::shape()).shape()
    }
}

#[cfg(test)]
mod tests {
    use corbits_core_derive::Shaped;
    use serde::Deserialize;

    use super::*;

    /// How it is sent.
    #[derive(Debug, PartialEq, Deserialize, Shaped)]
    #[serde(rename_all = "kebab-case")]
    enum Speed {
        NextDay,
        #[serde(rename = "slow")]
        Whenever,
    }

    /// An order.
    #[derive(Debug, PartialEq, Deserialize, Shaped)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Order {
        /// Its number,
        /// as printed.
        number_of: u32,
        speed: Option<Speed>,
        #[serde(default)]
        gift: bool,
        lines: Vec<String>,
    }

    #[test]
    fn a_shape_takes_what_serde_does() {
        let shape = Order::shape();
        let cases = [
            json!({ "numberOf": 1, "lines": [] }),
            json!({ "numberOf": 1, "lines": ["a"], "speed": "next-day", "gift": true }),
            json!({ "numberOf": 1, "lines": ["a"], "speed": null }),
            json!({ "numberOf": 1, "lines": ["a"], "speed": "slow" }),
            json!({ "numberOf": 1, "lines": ["a"], "speed": "whenever" }),
            json!({ "numberOf": -1, "lines": [] }),
            json!({ "numberOf": 1.5, "lines": [] }),
            json!({ "numberOf": 1.0, "lines": [] }),
            json!({ "numberOf": 4_294_967_296_u64, "lines": [] }),
            json!({ "numberOf": 1 }),
            json!({ "numberOf": 1, "lines": [], "gift": null }),
            json!({ "numberOf": 1, "lines": [], "note": "x" }),
            json!({ "number_of": 1, "lines": [] }),
        ];
        for value in cases {
            let taken = serde_json::from_value::<Order>(value.clone()).is_ok();
            assert_eq!(shape.issues(&value).is_empty(), taken, "{value}");
        }
    }

    #[test]
    fn a_schema_carries_the_doc_comments() {
        let schema = Order::shape().schema();
        assert_eq!(schema["description"], "An order.");
        let number_of = &schema["properties"]["numberOf"];
        assert_eq!(number_of["description"], "Its number, as printed.");
        assert_eq!(schema["required"], json!(["lines", "numberOf"]));
    }
}
