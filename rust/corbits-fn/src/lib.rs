#![doc = include_str!("../README.md")]

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
mod abi;
pub mod director;
mod taken;

use std::fmt::Display;
use std::future::Future;
use std::marker::PhantomData;

use serde::{de::DeserializeOwned, Serialize};

use director::{Cause, Command, Draft, Failure, State};

/// What `export!` expands to. Not API.
#[doc(hidden)]
pub mod __private {
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    pub use crate::abi::call;
    pub use crate::taken::{raw, taken};
    pub use crate::{answer, said, Function, ViaDecision, ViaFuture, ViaResult, ViaValue};
}

/// A function `export!` can export, by its arguments.
#[doc(hidden)]
#[diagnostic::on_unimplemented(
    message = "`export!` cannot export `{Self}`",
    label = "takes up to six owned arguments, each `Deserialize`",
    note = "a director's `decide` takes `&mut Draft` and answers `Result<(), Failure>`"
)]
pub trait Function<Args> {
    type Output;
    /// The function's answer to its input, or why the input is not its
    /// arguments.
    fn invoke(&self, input: &[u8]) -> Result<Self::Output, String>;
}

/// Called whatever the host gives it, as an arrow of no parameters is.
impl<F: Fn() -> O, O> Function<()> for F {
    type Output = O;
    fn invoke(&self, _: &[u8]) -> Result<O, String> {
        Ok(self())
    }
}

impl<F: Fn(A) -> O, A: DeserializeOwned, O> Function<(A,)> for F {
    type Output = O;
    fn invoke(&self, input: &[u8]) -> Result<O, String> {
        let input = serde_json::from_slice(input).map_err(|why| format!("input: {why}"))?;
        Ok(self(input))
    }
}

/// Several arguments arrive as a JSON list.
macro_rules! several {
    ($(($($arg:ident $value:ident),+))+) => {$(
        impl<F: Fn($($arg),+) -> O, $($arg: DeserializeOwned,)+ O> Function<($($arg,)+)> for F {
            type Output = O;
            fn invoke(&self, input: &[u8]) -> Result<O, String> {
                let ($($value,)+) =
                    serde_json::from_slice(input).map_err(|why| format!("input: {why}"))?;
                Ok(self($($value),+))
            }
        }
    )+};
}

several! {
    (A a, B b)
    (A a, B b, C c)
    (A a, B b, C c, D d)
    (A a, B b, C c, D d, E e)
    (A a, B b, C c, D d, E e, G g)
}

/// A `decide` that is given a [`director::Draft`].
#[doc(hidden)]
pub struct Drafted;

impl<F: Fn(&mut Draft<'_>) -> Result<(), Failure>> Function<Drafted> for F {
    type Output = Result<Vec<Command>, Failure>;
    fn invoke(&self, input: &[u8]) -> Result<Self::Output, String> {
        (|state: State, cause: Cause| {
            let mut run = Draft::new(&state, &cause);
            self(&mut run)?;
            run.finish()
        })
        .invoke(input)
    }
}

/// Tells an answer that is a `Result` from one that is the value.
#[doc(hidden)]
pub struct Said<O>(PhantomData<O>);

#[doc(hidden)]
#[must_use]
pub fn said<Args, F: Function<Args>>(_: &F) -> Said<F::Output> {
    Said(PhantomData)
}

/// Any `Result` is one, so that one whose error is no `Display` is refused
/// here and never written as a value, which a `Result` is to serde too.
#[doc(hidden)]
pub trait ViaResult<T, E> {
    fn written(&self, answer: Result<T, E>) -> Vec<u8>
    where
        T: Serialize,
        E: Display;
}

impl<T, E> ViaResult<T, E> for &Said<Result<T, E>> {
    fn written(&self, answer: Result<T, E>) -> Vec<u8>
    where
        T: Serialize,
        E: Display,
    {
        write(&match answer {
            Ok(value) => Answer::Ok(value),
            Err(why) => Answer::Error(why.to_string()),
        })
    }
}

/// A `decide`'s `Err` is the run's failure when it has a code.
#[doc(hidden)]
pub trait ViaDecision {
    fn written(&self, answer: Result<Vec<Command>, Failure>) -> Vec<u8>;
}

impl ViaDecision for &&Said<Result<Vec<Command>, Failure>> {
    // Compiled where it is called: in here it would have serde_json's writer
    // compiled for every library, which costs each of them.
    #[inline]
    fn written(&self, answer: Result<Vec<Command>, Failure>) -> Vec<u8> {
        (*self).written(director::decided(answer))
    }
}

/// Here for its error alone.
#[doc(hidden)]
#[diagnostic::on_unimplemented(
    message = "`export!` cannot export an `async fn`",
    label = "answers a future, and the host is told a value",
    note = "a function here has no clock, network or files to wait for: write it without `async`"
)]
pub trait Answered {}

#[doc(hidden)]
pub trait ViaFuture<F> {
    fn written(&self, answer: F) -> Vec<u8>
    where
        F: Answered;
}

impl<F: Future> ViaFuture<F> for &Said<F> {
    fn written(&self, _: F) -> Vec<u8>
    where
        F: Answered,
    {
        Vec::new()
    }
}

#[doc(hidden)]
pub trait ViaValue<O> {
    fn written(&self, answer: O) -> Vec<u8>
    where
        O: Serialize;
}

impl<T> ViaValue<T> for Said<T> {
    fn written(&self, answer: T) -> Vec<u8>
    where
        T: Serialize,
    {
        write(&Answer::Ok(answer))
    }
}

/// One call's answer to its input, both JSON: `{"ok": value}` or
/// `{"error": message}`.
#[doc(hidden)]
pub fn answer<Args, F: Function<Args>>(
    f: &F,
    input: &[u8],
    written: impl Fn(F::Output) -> Vec<u8>,
) -> Vec<u8> {
    match f.invoke(input) {
        Ok(answer) => written(answer),
        Err(why) => write(&Answer::<()>::Error(why)),
    }
}

fn write<O: Serialize>(answer: &Answer<O>) -> Vec<u8> {
    serde_json::to_vec(answer).unwrap_or_else(|why| {
        serde_json::to_vec(&Answer::<()>::Error(format!("output: {why}")))
            .expect("a string is always JSON")
    })
}

// The value is serialized as it is, so a struct keeps the order of its
// fields.
#[derive(Serialize)]
enum Answer<O> {
    #[serde(rename = "ok")]
    Ok(O),
    #[serde(rename = "error")]
    Error(String),
}

/// Exports each function named under its own name, for the host to call.
///
/// A function takes up to six arguments that are `DeserializeOwned` and
/// answers a value that is `Serialize`, or a `Result` of one whose error is
/// `Display`. The host sends several arguments as a JSON list, so a function
/// of one tuple takes them too. On any target but `wasm32-unknown-unknown`
/// this checks the signature and exports nothing.
///
/// ```
/// mod rules {
///     pub fn double(n: u32) -> Result<u32, String> {
///         n.checked_mul(2).ok_or_else(|| format!("{n} is too large"))
///     }
/// }
///
/// fn settles(cents: u32, paid: u32) -> bool {
///     paid >= cents
/// }
///
/// corbits_fn::export!(rules::double, settles);
/// ```
///
/// A director's `decide` may take a [`director::Draft`] instead, and its
/// `Err` fails the run under the code it has.
///
/// A function that borrows its arguments does not compile, for they are read
/// from the call:
///
/// ```compile_fail
/// fn length(text: &str) -> usize {
///     text.len()
/// }
///
/// corbits_fn::export!(length);
/// ```
///
/// Nor does one whose error has no words, which the host could not be told:
///
/// ```compile_fail,E0277
/// struct Refused;
///
/// fn total(cents: Vec<u32>) -> Result<u32, Refused> {
///     Ok(cents.iter().sum())
/// }
///
/// corbits_fn::export!(total);
/// ```
///
/// Nor an `async fn`, which has nothing to wait for:
///
/// ```compile_fail,E0277
/// async fn total(cents: Vec<u32>) -> u32 {
///     cents.iter().sum()
/// }
///
/// corbits_fn::export!(total);
/// ```
///
/// Nor does a name that is taken: the ABI's `alloc` and `trap_message`, one
/// that begins `corbits_`, and those of C's maths and memory functions, such
/// as `pow` and `round`, which Rust's own code calls by those names. Give the
/// function another:
///
/// ```compile_fail,E0080
/// fn pow(base: f64) -> f64 {
///     base.powf(2.5)
/// }
///
/// corbits_fn::export!(pow);
/// ```
///
/// Nor a raw identifier, whose `r#` the host would see:
///
/// ```compile_fail,E0080
/// fn r#match(order: u32) -> bool {
///     order == 7
/// }
///
/// corbits_fn::export!(r#match);
/// ```
#[macro_export]
macro_rules! export {
    ($($($part:ident)::+),+ $(,)?) => {
        $(
            const _: () = {
                const _: () = {
                    ::core::assert!(
                        !$crate::__private::raw($crate::__last!($($part)+)),
                        ::core::concat!(
                            "the host would see the r# of `", $crate::__last!($($part)+),
                            "`: give the function a name that is no keyword"
                        )
                    );
                    ::core::assert!(
                        !$crate::__private::taken($crate::__last!($($part)+)),
                        ::core::concat!(
                            "the name `", $crate::__last!($($part)+),
                            "` is taken in a WebAssembly library: give the function another"
                        )
                    );
                };

                fn answered(input: &[u8]) -> ::std::vec::Vec<u8> {
                    #[allow(unused_imports)]
                    use $crate::__private::{ViaDecision as _, ViaFuture as _, ViaResult as _, ViaValue as _};
                    let said = $crate::__private::said(&$($part)::+);
                    $crate::__private::answer(&$($part)::+, input, |answer| (&&&said).written(answer))
                }

                #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
                const _: fn(&[u8]) -> ::std::vec::Vec<u8> = answered;

                #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                #[unsafe(export_name = $crate::__last!($($part)+))]
                extern "C" fn export(at: *const u8, len: usize) -> u64 {
                    // SAFETY: function ABI 1: the host wrote the input's
                    // `len` bytes at `at`, which `alloc` gave it.
                    unsafe { $crate::__private::call(at, len, answered) }
                }
            };
        )+
    };
}

/// The name of a path's last part.
#[doc(hidden)]
#[macro_export]
macro_rules! __last {
    ($last:ident) => { stringify!($last) };
    ($first:ident $($rest:ident)+) => { $crate::__last!($($rest)+) };
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::{json, Value};

    use crate::__private::{ViaDecision as _, ViaResult as _, ViaValue as _};
    use crate::director::{Cause, Command, Draft, Failure, On, State};

    macro_rules! asked {
        ($input:expr, $f:expr) => {{
            let f = $f;
            let said = crate::said(&f);
            let written = crate::answer(&f, $input.as_bytes(), |answer| (&&&said).written(answer));
            String::from_utf8(written).unwrap()
        }};
    }

    fn half(n: u32) -> Result<u32, String> {
        if n % 2 == 0 {
            Ok(n / 2)
        } else {
            Err(format!("{n} is odd"))
        }
    }

    #[test]
    fn answers_a_value_or_an_error() {
        assert_eq!(asked!("4", half), r#"{"ok":2}"#);
        assert_eq!(asked!("3", half), r#"{"error":"3 is odd"}"#);
        assert_eq!(asked!("3", |n: u32| n + 1), r#"{"ok":4}"#);
    }

    #[test]
    fn says_which_side_was_not_the_type() {
        assert!(asked!("\"4\"", half).starts_with(r#"{"error":"input: "#));
        // A JSON object's keys are strings.
        let pairs = |(): ()| BTreeMap::from([((1, 2), 3)]);
        assert_eq!(
            asked!("null", pairs),
            r#"{"error":"output: key must be a string"}"#
        );
    }

    #[test]
    fn takes_several_arguments_as_a_list() {
        assert_eq!(asked!("[1,2]", |a: u32, b: u32| a + b), r#"{"ok":3}"#);
        assert_eq!(asked!("[1,2]", |(a, b): (u32, u32)| a + b), r#"{"ok":3}"#);
        assert!(asked!("[1]", |a: u32, b: u32| a + b).starts_with(r#"{"error":"input: "#));
        let six = |a: u8, b: u8, c: u8, d: u8, e: u8, f: u8| [f, e, d, c, b, a];
        assert_eq!(asked!("[1,2,3,4,5,6]", six), r#"{"ok":[6,5,4,3,2,1]}"#);
    }

    #[test]
    fn calls_a_function_of_no_arguments_whatever_it_is_given() {
        assert_eq!(asked!("null", || 7), r#"{"ok":7}"#);
        assert_eq!(asked!("{\"order\":7}", || 7), r#"{"ok":7}"#);
    }

    #[test]
    fn a_decide_takes_its_two_arguments_apart_or_as_a_tuple() {
        #[expect(
            clippy::needless_pass_by_value,
            reason = "as an author writes it, whom clippy's defaults let"
        )]
        fn decide(state: State, cause: Cause) -> Result<Vec<Command>, Failure> {
            Ok(match cause {
                Cause::Started { .. } => vec![Command::complete(&state.input::<u32>()?)?],
                _ => vec![],
            })
        }
        fn of_a_tuple((state, cause): (State, Cause)) -> Result<Vec<Command>, Failure> {
            decide(state, cause)
        }
        crate::export!(decide, of_a_tuple);

        let started = |payload| {
            let state = json!({ "status": { "trigger": { "type": "api", "payload": payload } } });
            json!([state, { "type": "started", "at": "2026-01-01T00:00:00.000Z" }]).to_string()
        };
        let completed = r#"{"ok":[{"type":"complete","output":{"ref":"json:7"}}]}"#;
        assert_eq!(asked!(started(json!(7)), decide), completed);
        assert_eq!(asked!(started(json!(7)), of_a_tuple), completed);
        let refused = asked!(started(json!("7")), decide);
        assert!(refused.starts_with(r#"{"error":"the run's input: "#));
    }

    #[test]
    fn a_decide_that_fails_under_a_code_fails_the_run_with_it() {
        fn told(_: State, cause: Cause) -> Result<Vec<Command>, Failure> {
            let Cause::Input { event } = cause else {
                return Ok(vec![]);
            };
            Err(serde_json::from_value(event.data).unwrap())
        }
        fn drafted(run: &mut Draft) -> Result<(), Failure> {
            run.complete(1);
            match run.on() {
                On::Input(_, event) => Err(serde_json::from_value(event.data.clone()).unwrap()),
                _ => Ok(()),
            }
        }
        fn otherwise(_: State, _: Cause) -> Result<u32, Failure> {
            Err(Failure::new("mine", "no"))
        }
        crate::export!(told, drafted, otherwise);

        let of = |why| {
            let event = json!({ "kind": "input.signal", "data": why });
            json!([{ "status": {} }, { "type": "input", "event": event }]).to_string()
        };
        let both = |why: Value| {
            let answer = asked!(of(why.clone()), told);
            assert_eq!(asked!(of(why), drafted), answer);
            answer
        };
        assert_eq!(
            both(json!({ "code": "closed", "message": "shut", "retryable": false })),
            r#"{"ok":[{"type":"fail","error":{"message":"shut","code":"closed","retryable":false}}]}"#
        );
        // Words alone are thrown.
        assert_eq!(both(json!({ "message": "shut" })), r#"{"error":"shut"}"#);
        // Only a node may end a run with these.
        for code in ["schedule-to-start-exceeded", "unserved-after-start"] {
            assert_eq!(
                both(json!({ "code": code, "message": "late" })),
                r#"{"ok":[{"type":"fail","error":{"message":"late","code":"child-failed"}}]}"#
            );
        }
        // What is no `decide` answers its error in words.
        assert_eq!(asked!(of(json!(1)), otherwise), r#"{"error":"mine: no"}"#);
    }
}
