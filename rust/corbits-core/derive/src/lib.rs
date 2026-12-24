//! The macros of `corbits-core`, which re-exports each beside what it is of.
//! Each writes items a person could, and nothing else: `cargo expand` or
//! rust-analyzer's "Expand macro" shows them.

use proc_macro::TokenStream;
use proc_macro2::Span;
use syn::meta::ParseNestedMeta;
use syn::{parse_macro_input, DeriveInput, Error, LitStr, Path, Result};

mod document;
mod later;
mod shaped;
mod tool;

/// The shape a type has in JSON, read off its fields and its `serde`
/// attributes. Doc comments become the descriptions a model reads.
///
/// It takes a struct with named fields, and an enum whose variants hold
/// nothing, named fields or one value. What the variants are in JSON is as
/// `serde` has it: under the name of each, or with `#[serde(tag = "..")]` and
/// `content` beside or around what each holds. `tag` is what models are best
/// at. What it can only tell once it is run, a tagged variant that holds a
/// string say, is a panic of `shape()`. A `serde` attribute it cannot follow is a compile error, so a
/// shape takes nothing that `serde` does not. A type that holds itself has no
/// shape this can write. What a type parameter stands for is `Shaped` too.
///
/// `#[shaped(crate = "..")]` says where `corbits-core` is, for a crate that
/// has it under another name.
#[proc_macro_derive(Shaped, attributes(serde, shaped))]
pub fn shaped(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    shaped::expand(&input)
        .unwrap_or_else(syn::Error::into_compile_error)
        .into()
}

/// Makes a function a tool. The function stays as it is. Beside it comes a
/// struct of the same name whose fields are the function's arguments:
///
/// ```text
/// /// Charges the card.
/// #[tool]
/// async fn charge(order: String, cents: u32) -> Result<Payment, Failure> { .. }
///
/// // comes with
/// struct charge { order: String, cents: u32 }           // Serialize, Deserialize, Shaped
/// impl Arguments for charge { type Output = Payment; const NAME: &str = "charge"; }
/// impl charge {
///     const NAME: &str = "charge";
///     const TOOL: ToolName<charge, Payment> = ToolName::new("charge");
///     fn tool() -> Tool { .. }
/// }
/// ```
///
/// So `charge(id, 40).await` runs it here and now, `run.call(charge { order,
/// cents })` has a run call it, and `.tool(charge::tool())` gives it to an
/// agent or a director.
///
/// - The doc comment is what a model chooses the tool by. An argument's doc
///   comment and `#[serde(..)]` go to its field.
///   Both are part of what an agent decides by, so of its hash: a changed doc
///   comment is a new version of the agent, and a run that began before goes
///   on only where the old version is still served. A workflow's version is
///   what its author says it is.
/// - A `#[with]` argument is what the tool works on and no caller sends, a
///   database's pool: `charge::tool(pool)` takes it, and each call has a clone.
/// - A [`ToolUse`] argument is the call's own context.
/// - A function that answers no `Result` cannot fail. One that answers a
///   `Result<_, Failure>` can say with it whether and when to call it again.
/// - One that awaits nothing need not be `async`. It must not block.
/// - `#[tool(name = "..")]` names it otherwise. `#[tool(needs_approval)]`
///   marks it as the method of `Tool` does.
/// - `#[tool(crate = "..")]` says where `corbits-core` is, for a crate that
///   has it under another name.
///
/// The struct is a type and the function a value, so both have the one name,
/// and `use tools::charge` brings both. A module of that name in the same
/// place is a type too, and clashes: do not put `charge` in `mod charge` and
/// bring it out by `use charge::charge`.
///
/// [`ToolUse`]: https://docs.rs/corbits-core
#[proc_macro_attribute]
pub fn tool(args: TokenStream, item: TokenStream) -> TokenStream {
    tool::expand(args.into(), &item.into()).into()
}

/// The path in `crate = ".."`, for a macro used where `corbits-core` has
/// another name.
fn krate(meta: &ParseNestedMeta) -> Result<Path> {
    let path: LitStr = meta.value()?.parse()?;
    // Told of where it was written, and no lint's matter: it is the macro's.
    let at = Span::call_site().located_at(path.span());
    path.parse::<Path>()?;
    LitStr::new(&path.value(), at).parse()
}

/// All of them, or every error there is, so an author sees each at once.
fn gather<T>(all: impl Iterator<Item = Result<T>>) -> Result<Vec<T>> {
    let (mut good, mut bad) = (Vec::new(), None::<Error>);
    for each in all {
        match (each, &mut bad) {
            (Ok(each), _) => good.push(each),
            (Err(error), Some(errors)) => errors.combine(error),
            (Err(error), None) => bad = Some(error),
        }
    }
    bad.map_or(Ok(good), Err)
}

/// A workflow document kept as a file beside the code, read and checked when
/// the program is compiled: `include_workflow_document!("order.json")`. The
/// path is from the file it is written in, as `include_str!`'s is.
#[proc_macro]
pub fn include_workflow_document(input: TokenStream) -> TokenStream {
    let path = parse_macro_input!(input as syn::LitStr);
    document::file(&path)
        .unwrap_or_else(document::refused)
        .into()
}

/// `corbits_core::document::call`, which says where the crate is.
#[doc(hidden)]
#[proc_macro]
pub fn __call(input: TokenStream) -> TokenStream {
    later::call(input.into()).into()
}

/// `corbits_core::document::later`, which says where the crate is.
#[doc(hidden)]
#[proc_macro]
pub fn __later(input: TokenStream) -> TokenStream {
    later::later(input.into()).into()
}
