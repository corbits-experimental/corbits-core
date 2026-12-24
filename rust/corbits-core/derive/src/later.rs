//! `call!` and `later!`: a struct's literal whose fields a run will know.
//! What they write is the literal itself, in a closure that nobody calls, for
//! the compiler to check, and each field's selector beside it.

use proc_macro2::{Delimiter, Group, Span, TokenStream, TokenTree};
use quote::{quote, quote_spanned};
use syn::ext::IdentExt;
use syn::spanned::Spanned;
use syn::{Error, Expr, ExprStruct, Ident, Member, Result};

/// `[path of corbits-core] what was written`
fn parts(input: TokenStream) -> (TokenStream, TokenStream) {
    let mut input = input.into_iter();
    let core = match input.next() {
        Some(TokenTree::Group(group)) => group.stream(),
        _ => quote!(::corbits_core),
    };
    (core, input.collect())
}

pub fn call(input: TokenStream) -> TokenStream {
    const WHAT: &str = "a tool's arguments, as in `call!(charge { order: order.id })`";
    let (core, input) = parts(input);
    let at = input.clone();
    written(&core, input, WHAT, |expr| match expr {
        Expr::Struct(call) => Ok(call),
        Expr::MethodCall(more) => Err(Error::new(
            more.method.span(),
            format!(
                "close `call!(..)` before this: `call!(charge {{ .. }}).{}(..)`",
                more.method
            ),
        )),
        Expr::Path(_) => Err(Error::new(
            expr.span(),
            "a tool with no arguments is `call!(tick {})`; one whose input is a whole value is `tool(charge::TOOL).input(&order)`",
        )),
        other => Err(Error::new(
            other.span(),
            format!("`call!` takes {WHAT}; a tool known by its name alone is `tool(\"charge\")`"),
        )),
    })
    .map_or_else(Error::into_compile_error, |(lets, held)| {
        let at = at.into_iter().next().map_or_else(Span::call_site, |t| t.span());
        let make = quote!(#core::document::make::written);
        quote_spanned!(at=> { #lets #make::call(&#held) })
    })
}

pub fn later(input: TokenStream) -> TokenStream {
    let (core, input) = parts(input);
    let make = quote!(#core::document::make::written);
    let expr = match read(input, "a value") {
        Ok(expr) => expr,
        Err(why) => return why.into_compile_error(),
    };
    let written = match &expr {
        Expr::Struct(object) => literal(&core, object).map(|(lets, held)| quote!({ #lets #held })),
        Expr::Array(list) => Err(Error::new(
            list.span(),
            "a list of what a run will know is `list([&order.id, &order.item])`",
        )),
        other => lent(other).map(|lent| quote_spanned!(other.span()=> #make::plain(#lent))),
    };
    written.unwrap_or_else(Error::into_compile_error)
}

fn read(input: TokenStream, what: &str) -> Result<Expr> {
    if input.is_empty() {
        return Err(Error::new(Span::call_site(), format!("give it {what}")));
    }
    syn::parse2(input)
}

fn written(
    core: &TokenStream,
    input: TokenStream,
    what: &str,
    pick: impl Fn(&Expr) -> Result<&ExprStruct>,
) -> Result<(TokenStream, Ident)> {
    let expr = read(input, what)?;
    literal(core, pick(&expr)?)
}

/// The `let`s that make a struct's literal, and the name of the last, which
/// is the `Later` of it.
fn literal(core: &TokenStream, object: &ExprStruct) -> Result<(TokenStream, Ident)> {
    let mut all = Written {
        make: quote!(#core::document::make::written),
        lets: Vec::new(),
        errors: None,
    };
    all.part(&Expr::Struct(object.clone()));
    if let Some(errors) = all.errors {
        return Err(errors);
    }
    let held = name(all.lets.len() - 1, Span::call_site());
    let lets = &all.lets;
    Ok((quote!(#(#lets)*), held))
}

/// `at` is the reader's own place: rustc tells of a wrong part there only if
/// its name is of the reader's program too.
fn name(n: usize, at: Span) -> Ident {
    Ident::new(&format!("__part_{n}"), at)
}

/// These tokens told of at another place, and meaning what they did: rustc
/// tells of a wrong argument where the whole call seems to be.
fn placed(tokens: &TokenStream, at: Span) -> TokenStream {
    let each = tokens.clone().into_iter().map(|mut token| {
        token.set_span(token.span().located_at(at));
        token
    });
    each.collect()
}

/// Why an expression of the async function is none of a document's.
fn refused(expr: &Expr) -> Option<&'static str> {
    Some(match expr {
        Expr::Try(_) | Expr::Await(_) => "nothing is awaited here: a document is written down, not run. The step that reads what this one gives comes after it",
        Expr::Binary(_) | Expr::Unary(_) => "a document computes nothing: have a `compute` step do it, or bind what this program knows now with `let` before",
        Expr::Closure(_) | Expr::Async(_) => "a step is given a value",
        _ => return None,
    })
}

/// The expression by reference, for a part of a value is nobody's to give
/// away.
fn lent(expr: &Expr) -> Result<TokenStream> {
    // `-1` is known now.
    let is_known = matches!(expr, Expr::Unary(unary) if matches!(*unary.expr, Expr::Lit(_)));
    match refused(expr) {
        Some(why) if !is_known => Err(Error::new(expr.span(), why)),
        _ => Ok(quote_spanned!(expr.span()=> &#expr)),
    }
}

struct Written {
    make: TokenStream,
    lets: Vec<TokenStream>,
    errors: Option<Error>,
}

impl Written {
    fn no(&mut self, why: Error) -> (TokenStream, TokenStream) {
        match &mut self.errors {
            Some(errors) => errors.combine(why),
            none => *none = Some(why),
        }
        (TokenStream::new(), TokenStream::new())
    }

    /// How a value is read, and an expression of the type it is read as.
    fn part(&mut self, expr: &Expr) -> (TokenStream, TokenStream) {
        let make = self.make.clone();
        match expr {
            Expr::Struct(object) => {
                let (mut fields, mut checks) = (Vec::new(), Vec::new());
                for field in &object.fields {
                    let (read, is) = self.part(&field.expr);
                    let Member::Named(member) = &field.member else {
                        let why = "a document's objects have names";
                        return self.no(Error::new(field.member.span(), why));
                    };
                    let said = member.unraw().to_string();
                    fields.push(quote!((#said, #read)));
                    checks.push(quote!(#member: #is));
                }
                if let Some(rest) = &object.rest {
                    let why = "say each field here; for the whole of a value it is `tool(charge::TOOL).input(&order)`, and for some of it `object().merge(&order).with(\"cents\", 5)`";
                    return self.no(Error::new(rest.span(), why));
                }
                let path = &object.path;
                // The braces their author wrote, for an error to be told there.
                let mut body = Group::new(Delimiter::Brace, quote!(#(#checks,)*));
                body.set_span(object.brace_token.span.join());
                let is = quote!(#path #body);
                let held = name(self.lets.len(), Span::call_site());
                self.lets
                    .push(quote!(let #held = #make::filled(|| #is, ::std::vec![#(#fields),*]);));
                let of = quote_spanned!(object.path.span()=> #make::of(&#held));
                (quote!(#make::given(&#held)), of)
            }
            Expr::Array(items) => {
                let all = items.elems.iter().map(|item| self.part(item));
                let (reads, checks): (Vec<_>, Vec<_>) = all.collect::<Vec<_>>().into_iter().unzip();
                (
                    quote!(#make::list_of(::std::vec![#(#reads),*])),
                    quote_spanned!(items.bracket_token.span.join()=> ::std::vec![#(#checks),*]),
                )
            }
            other => {
                let lent = match lent(other) {
                    Ok(lent) => lent,
                    Err(why) => return self.no(why),
                };
                let at = other.span();
                let held = name(self.lets.len(), at);
                self.lets.push(quote_spanned!(at=> let #held = #lent;));
                let is = placed(&make, at);
                (
                    quote!(#make::given(#held)),
                    quote_spanned!(at=> #is::is(#held)),
                )
            }
        }
    }
}
