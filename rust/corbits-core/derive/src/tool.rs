//! `#[tool]`.

use proc_macro2::{Span, TokenStream, TokenTree};
use quote::{quote, quote_spanned, ToTokens};
use syn::ext::IdentExt;
use syn::spanned::Spanned;
use syn::{
    parse_quote, Attribute, DeriveInput, Error, FnArg, Ident, ItemFn, LitStr, Pat, Path, Result,
    ReturnType, Safety, Signature, Type,
};

use crate::{gather, krate, shaped};

struct Options {
    name: Option<LitStr>,
    needs_approval: bool,
    core: Path,
}

fn options(args: TokenStream) -> Result<Options> {
    let mut options = Options {
        name: None,
        needs_approval: false,
        core: parse_quote!(::corbits_core),
    };
    let read = syn::meta::parser(|meta| {
        if meta.path.is_ident("name") {
            let name: LitStr = meta.value()?.parse()?;
            if name.value().is_empty() {
                return Err(Error::new(name.span(), "a tool's name is not empty"));
            }
            options.name = Some(name);
        } else if meta.path.is_ident("needs_approval") {
            options.needs_approval = true;
        } else if meta.path.is_ident("crate") {
            options.core = krate(&meta)?;
        } else {
            return Err(
                meta.error("a tool takes `name = \"..\"`, `needs_approval` and `crate = \"..\"`")
            );
        }
        Ok(())
    });
    syn::parse::Parser::parse2(read, args)?;
    Ok(options)
}

/// The function as it was written comes out whatever is wrong with it, so
/// one mistake is one error, and an editor still knows the function.
pub fn expand(args: TokenStream, item: &TokenStream) -> TokenStream {
    let Ok(mut function) = syn::parse2::<ItemFn>(item.clone()) else {
        let error = Error::new(item.span(), "`#[tool]` takes a function").into_compile_error();
        return quote!(#error #item);
    };
    let made = options(args).and_then(|options| made(&function, &options));
    for input in &mut function.sig.inputs {
        if let FnArg::Typed(input) = input {
            input.attrs.retain(|attr| !is_ours(attr));
        }
    }
    let made = made.unwrap_or_else(Error::into_compile_error);
    // Its arguments come out of a log, so none can be the `&str` clippy asks
    // for. Its docs are for a model, which reads no `# Errors`. And a tool is
    // most often `async`, so one that awaits nothing yet is no mistake.
    quote! {
        #[allow(
            clippy::missing_errors_doc,
            clippy::missing_panics_doc,
            clippy::needless_pass_by_value,
            clippy::unused_async
        )]
        #function
        #made
    }
}

fn is_ours(attr: &Attribute) -> bool {
    let ours = ["doc", "serde", "with"];
    ours.iter().any(|name| attr.path().is_ident(name))
}

enum Input {
    /// A field of the arguments.
    Sent(Vec<Attribute>, Ident, Type),
    /// What `#[with]` marks.
    With(Ident, Type),
    Used,
}

fn input(input: &FnArg) -> Result<Input> {
    let FnArg::Typed(input) = input else {
        return Err(Error::new(
            input.span(),
            "a tool is a function of its own: give it what it works on by a `#[with]` argument",
        ));
    };
    let mut attrs = input.attrs.iter();
    if let Some(cfg) = attrs.find(|a| a.path().is_ident("cfg") || a.path().is_ident("cfg_attr")) {
        return Err(Error::new(
            cfg.span(),
            "a tool's arguments are the same in every build: put the `cfg` on the function",
        ));
    }
    let ty = (*input.ty).clone();
    let last = |ty: &Type| last(ty).is_some_and(|name| name == "ToolUse");
    if last(&ty) {
        return Ok(Input::Used);
    }
    let by_value = |ty: &Type| Error::new(ty.span(), "a tool is given its `ToolUse` by value");
    let Pat::Ident(name) = &*input.pat else {
        return Err(Error::new(
            input.pat.span(),
            "a tool's argument has a name, which the caller sends it under",
        ));
    };
    if let Type::ImplTrait(_) = ty {
        return Err(Error::new(ty.span(), "a tool's argument has one type"));
    }
    let name = name.ident.clone();
    let is_with = |attr: &&Attribute| attr.path().is_ident("with");
    if let Some(with) = input.attrs.iter().find(is_with) {
        return held(with, &input.attrs, name, ty);
    }
    if let Type::Reference(to) = &ty {
        if last(&to.elem) {
            return Err(by_value(&ty));
        }
    }
    if let Some(at) = borrowed(ty.to_token_stream()) {
        return Err(Error::new(
            at,
            "a tool owns its arguments, which come out of a log: `String` for `&str`",
        ));
    }
    let attrs = input.attrs.iter().filter(|attr| is_ours(attr)).cloned();
    Ok(Input::Sent(attrs.collect(), name, ty))
}

/// The argument that `with` marks.
fn held(with: &Attribute, attrs: &[Attribute], name: Ident, ty: Type) -> Result<Input> {
    with.meta.require_path_only()?;
    if let Some(serde) = attrs.iter().find(|attr| attr.path().is_ident("serde")) {
        return Err(Error::new(
            serde.span(),
            "no caller sends a `#[with]` argument, so `serde` reads none",
        ));
    }
    match &ty {
        Type::Reference(to) if to.lifetime.as_ref().is_none_or(|of| of.ident != "static") => {
            Err(Error::new(
                ty.span(),
                "each call is given a clone of a `#[with]` argument: take it by value, an `Arc` say",
            ))
        }
        _ => Ok(Input::With(name, ty)),
    }
}

/// Where a type borrows.
fn borrowed(ty: TokenStream) -> Option<Span> {
    let mut tokens = ty.into_iter().peekable();
    while let Some(token) = tokens.next() {
        match token {
            TokenTree::Punct(punct) if punct.as_char() == '&' => return Some(punct.span()),
            TokenTree::Punct(punct) if punct.as_char() == '\'' => match tokens.peek() {
                Some(TokenTree::Ident(name)) if name == "static" => {}
                _ => return Some(punct.span()),
            },
            TokenTree::Group(group) => {
                if let Some(at) = borrowed(group.stream()) {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

fn last(ty: &Type) -> Option<&Ident> {
    match ty {
        Type::Path(path) => path.path.segments.last().map(|segment| &segment.ident),
        _ => None,
    }
}

/// Whether a type is a `Result` by what it is called.
fn is_result(ty: &Type) -> bool {
    last(ty).is_some_and(|name| name.to_string().ends_with("Result"))
}

/// What no tool can be, whatever its arguments are.
fn callable(sig: &Signature) -> Result<()> {
    if let Some(generic) = sig.generics.params.first() {
        return Err(Error::new(
            generic.span(),
            "a tool's types are known: it takes no parameters",
        ));
    }
    if let Safety::Unsafe(keyword) = &sig.safety {
        return Err(Error::new(
            keyword.span(),
            "a tool is called with whatever a model sends: it cannot be `unsafe`",
        ));
    }
    if let ReturnType::Type(_, ty) = &sig.output {
        if let Type::ImplTrait(_) = **ty {
            return Err(Error::new(ty.span(), "what a tool answers has one type"));
        }
    }
    Ok(())
}

/// What the function answers: the type, a call of it as a `Result`, and a
/// check that compiles when it is one a tool may answer.
fn answer(sig: &Signature, call: &TokenStream, core: &Path) -> [TokenStream; 3] {
    let unit: Type = parse_quote!(());
    let answers = match &sig.output {
        ReturnType::Default => &unit,
        ReturnType::Type(_, ty) => &**ty,
    };
    let at = answers.span();
    if is_result(answers) {
        let result = quote_spanned!(at=> <#answers as #core::__private::Answers>);
        let check = quote_spanned! {at=>
            #core::__private::told::<#result::Output, #result::Error>();
        };
        return [quote!(#result::Output), call.clone(), check];
    }
    // Named otherwise, a `Result` would be an answer like any other, and its
    // `Err` told as a success.
    let check = quote_spanned! {at=>
        #core::__private::told::<#answers, ::core::convert::Infallible>();
        {
            #[allow(unused_imports)]
            use #core::__private::NoResult as _;
            ::core::assert!(
                !#core::__private::Probe::<#answers>::IS_RESULT,
                "this is a `Result` by another name: write `Result<..>` out, or a tool's failure is told as its answer"
            );
        }
    };
    let call = quote!(::core::result::Result::<_, ::core::convert::Infallible>::Ok(#call));
    [answers.to_token_stream(), call, check]
}

/// A tool whose one argument is `input` is sent a value that is no object as
/// that, by a document's step too.
fn whole(name: &Ident, sent_as: &[(String, Type)], core: &Path) -> TokenStream {
    let [(only, ty)] = sent_as else {
        return TokenStream::new();
    };
    if only != "input" {
        return TokenStream::new();
    }
    let of = [quote!(Later), quote!(StepRef)].map(|of| quote!(#core::document::#of<#ty>));
    let of = of.iter().flat_map(|of| [quote!(#of), quote!(&#of)]);
    quote!(#(
        #[diagnostic::do_not_recommend]
        impl #core::document::accepts::Reads<#name> for #of {}
    )*)
}

fn made(function: &ItemFn, options: &Options) -> Result<TokenStream> {
    let sig = &function.sig;
    let core = &options.core;
    let (vis, name) = (&function.vis, &sig.ident);
    callable(sig)?;
    let description = shaped::doc(&function.attrs);
    if description.is_empty() {
        return Err(Error::new(
            name.span(),
            "say what the tool does in a doc comment: a model chooses it by that",
        ));
    }
    let plain = name.unraw().to_string();
    let said = options.name.as_ref().map_or(plain.clone(), LitStr::value);

    // Nothing the author can name.
    let own = |name: &str| Ident::new(name, Span::mixed_site());
    let (sent, used) = (own("sent"), own("used"));
    let (mut fields, mut withs, mut passed) = (Vec::new(), Vec::new(), Vec::new());
    let mut readable = Vec::new();
    let (mut is_used, mut sent_as) = (false, Vec::new());
    for (each, at) in gather(sig.inputs.iter().map(|each| Ok((input(each)?, each))))? {
        match each {
            Input::Sent(attrs, name, ty) => {
                passed.push(quote!(#sent.#name));
                readable.push(quote_spanned!(ty.span()=> #core::__private::sent::<#ty>();));
                sent_as.push((name.unraw().to_string(), ty.clone()));
                fields.push(quote!(#(#attrs)* #vis #name: #ty));
            }
            Input::With(name, ty) => {
                passed.push(name.to_token_stream());
                withs.push((name, ty));
            }
            Input::Used if is_used => {
                return Err(Error::new(at.span(), "a tool is given one `ToolUse`"));
            }
            Input::Used => {
                is_used = true;
                passed.push(used.to_token_stream());
            }
        }
    }

    let wait = sig.asyncness.map(|_| quote!(.await));
    let [output, ran, told] = answer(sig, &quote!(#name(#(#passed),*)#wait), core);
    let held = withs
        .iter()
        .map(|(_, ty)| quote_spanned!(ty.span()=> #core::__private::with::<#ty>();));
    let check = quote!(#(#readable)* #(#held)* #told);
    let takes = withs.iter().map(|(name, ty)| quote!(#name: #ty));
    let clones = withs
        .iter()
        .map(|(name, _)| quote!(let #name = ::core::clone::Clone::clone(&#name);));
    let approval = options.needs_approval.then(|| quote!(.needs_approval()));

    let shape: DeriveInput = parse_quote!(struct #name { #(#fields),* });
    let shape = shaped::implement(&shape, core)?;
    let serde = quote!(#core::__private::serde).to_string();
    // rustdoc finds no function by a keyword.
    let link = if *name == plain {
        format!("[`{name}`](fn@{name})")
    } else {
        format!("`{plain}`")
    };
    let of_arguments = format!("The arguments of the tool {link}: {description}");
    // What is wrong with the function is told at its name, and first at the
    // type that is wrong.
    let at = Span::call_site().located_at(name.span());
    // Each is there in the builds the function is in.
    let cfgs = function
        .attrs
        .iter()
        .filter(|attr| attr.path().is_ident("cfg"));
    let cfgs = quote!(#(#cfgs)*);
    let whole = whole(name, &sent_as, core);
    Ok(quote_spanned! {at=>
        #cfgs
        const _: () = { #check };

        #cfgs const _: () = { #whole };

        #cfgs
        #[doc = #of_arguments]
        #[allow(non_camel_case_types, missing_docs, missing_debug_implementations)]
        #[derive(#core::__private::serde::Serialize, #core::__private::serde::Deserialize)]
        #[serde(crate = #serde)]
        #vis struct #name { #(#fields),* }

        #cfgs
        #shape

        #cfgs
        impl #core::Arguments for #name {
            type Output = #output;
            const NAME: &'static str = #said;
        }

        #cfgs
        #[allow(dead_code, non_upper_case_globals)]
        impl #name {
            /// The tool's name, which a pattern may hold.
            #vis const NAME: &'static str = #said;

            /// The tool's name, with its types.
            #vis const TOOL: #core::ToolName<Self, <Self as #core::Arguments>::Output> =
                #core::ToolName::new(#said);

            /// The tool, for an agent or a director to carry.
            #vis fn tool(#(#takes),*) -> #core::Tool {
                #core::Tool::new(Self::TOOL, #description, move |#sent: Self, #used: #core::ToolUse| {
                    #(#clones)*
                    let _ = (&#sent, &#used);
                    async move { #ran }
                })#approval
            }
        }
    })
}
