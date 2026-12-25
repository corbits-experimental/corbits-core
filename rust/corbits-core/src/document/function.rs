//! The pure functions a document names.

use std::fmt;
use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::modules::Shape;
use crate::shaped::Shaped;
use crate::values::{read, written};

/// What a loop's `while` and `carry` are given: one iteration, once it is
/// done.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[allow(clippy::exhaustive_structs, reason = "a test writes one")]
pub struct Turn<I, O = I> {
    /// What the run of it was given.
    pub input: I,
    /// What it completed with.
    pub output: O,
    /// Which it was, from 1.
    pub iteration: u64,
}

impl<I: Shaped, O: Shaped> Shaped for Turn<I, O> {
    fn shape() -> Shape {
        let turn = Shape::object()
            .required("input", I::shape())
            .required("output", O::shape());
        turn.required("iteration", u64::shape()).shape()
    }
}

/// A function a [`Registry`](super::Registry) takes: `fn(A) -> O` for a
/// `compute`, a `while` and a `carry`, `fn(A, B) -> O` for a `where`, which
/// is given the input that came and what its own step reads. Either may
/// answer a `Result<O, E>`, whose `Err` fails the step. `Marker` tells them
/// apart.
#[diagnostic::on_unimplemented(
    message = "`{Self}` is no function a document can name",
    label = "must be `fn(A) -> O` or `fn(A, B) -> O`, or answer a `Result<O, E>`",
    note = "a name with types says which: from `{Args}` to `{O}` here",
    note = "it takes one argument (a `compute`'s input, a loop's `Turn`), or two for a `where`",
    note = "each argument is `Deserialize` and `Shaped`, `O` is `Serialize` and `Shaped`, and `E` can be displayed"
)]
pub trait PureFn<Args, O, Marker>: Send + Sync + 'static {
    #[doc(hidden)]
    fn apply(&self, name: &str, args: &[Value]) -> Result<O, String>;

    #[doc(hidden)]
    fn takes() -> Vec<Shape>;
}

fn argument<T: DeserializeOwned>(name: &str, args: &[Value], at: usize) -> Result<T, String> {
    let null = Value::Null;
    let value = args.get(at).unwrap_or(&null);
    read(&format!("what {name} is given"), value).map_err(|why| why.to_string())
}

macro_rules! pure {
    ($($arg:ident $at:tt),+) => {
        impl<F, $($arg,)+ O> PureFn<($($arg,)+), O, ()> for F
        where
            F: Fn($($arg),+) -> O + Send + Sync + 'static,
            $($arg: DeserializeOwned + Shaped,)+
            O: Serialize + Shaped,
        {
            fn apply(&self, name: &str, args: &[Value]) -> Result<O, String> {
                Ok(self($(argument::<$arg>(name, args, $at)?),+))
            }

            fn takes() -> Vec<Shape> {
                vec![$($arg::shape()),+]
            }
        }

        impl<F, $($arg,)+ O, E> PureFn<($($arg,)+), O, (E,)> for F
        where
            F: Fn($($arg),+) -> Result<O, E> + Send + Sync + 'static,
            $($arg: DeserializeOwned + Shaped,)+
            O: Serialize + Shaped,
            E: fmt::Display,
        {
            fn apply(&self, name: &str, args: &[Value]) -> Result<O, String> {
                self($(argument::<$arg>(name, args, $at)?),+).map_err(|why| why.to_string())
            }

            fn takes() -> Vec<Shape> {
                vec![$($arg::shape()),+]
            }
        }
    };
}

pure!(A 0);
pure!(A 0, B 1);

/// Functions that are known by their content, not by a version their author
/// gives them: a WebAssembly library made with `corbits-fn`, by whatever
/// runs it here. A workflow hashes one of them as the TypeScript SDK does,
/// so the same document has the same hash in both.
pub trait FunctionLibrary: Send + Sync {
    /// `sha256-` and the SHA-256 of the library's bytes, in hex.
    fn address(&self) -> &str;

    /// The names of its functions.
    fn names(&self) -> Vec<String>;

    /// Calls one of them. No value is JavaScript's `undefined`.
    ///
    /// # Errors
    ///
    /// What the function refused its arguments with.
    fn call(&self, name: &str, args: &[Value]) -> Result<Option<Value>, String>;
}

type Code = dyn Fn(&[Value]) -> Result<Option<Value>, String> + Send + Sync;

#[derive(Clone)]
pub(super) struct Function {
    pub name: String,
    /// What a hash holds of it.
    pub identity: Value,
    /// The JSON Schemas of its arguments, when it says them.
    pub takes: Vec<Value>,
    /// That of its answer.
    pub answers: Option<Value>,
    code: Arc<Code>,
}

impl fmt::Debug for Function {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Function({})", self.name)
    }
}

impl Function {
    pub(super) fn call(&self, args: &[Value]) -> Result<Option<Value>, String> {
        (self.code)(args)
    }

    pub(super) fn of_library(library: &Arc<dyn FunctionLibrary>, name: String) -> Self {
        let (held, own) = (library.clone(), name.clone());
        Self {
            identity: json!({ "wasm": library.address(), "export": name }),
            name,
            takes: Vec::new(),
            answers: None,
            code: Arc::new(move |args| held.call(&own, args)),
        }
    }

    pub(super) fn native<Args, O: Serialize + Shaped, Marker, F: PureFn<Args, O, Marker>>(
        name: String,
        version: &str,
        run: F,
    ) -> Self {
        let own = name.clone();
        let code = move |args: &[Value]| {
            let answered = run.apply(&own, args)?;
            let answered = written(&format!("what {own} answers"), &answered);
            answered.map(Some).map_err(|why| why.to_string())
        };
        Self {
            identity: json!({ "rust": name, "version": version }),
            name,
            takes: F::takes().iter().map(Shape::written).collect(),
            answers: Some(O::shape().written()),
            code: Arc::new(code),
        }
    }
}
