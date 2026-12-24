//! `#[derive(Shaped)]`, which `corbits-core` re-exports beside its trait.

use proc_macro2::{Span, TokenStream, TokenTree};
use quote::{quote, quote_spanned, ToTokens};
use syn::ext::IdentExt;
use syn::spanned::Spanned;
use syn::{
    parse_quote, Attribute, Data, DataEnum, DeriveInput, Error, Expr, ExprLit, Field, Fields,
    FieldsNamed, Ident, Lit, LitStr, Meta, Path, Result, Token, Type,
};

use crate::{gather, krate};

/// `#[shaped(crate = "..")]`, or the crate under its own name.
fn named(attrs: &[Attribute]) -> Result<Path> {
    let mut named = None;
    for attr in attrs.iter().filter(|attr| attr.path().is_ident("shaped")) {
        attr.parse_nested_meta(|meta| {
            if !meta.path.is_ident("crate") {
                return Err(meta.error("`#[shaped(..)]` takes `crate = \"..\"` alone"));
            }
            named = Some(krate(&meta)?);
            Ok(())
        })?;
    }
    Ok(named.unwrap_or_else(|| parse_quote!(::corbits_core)))
}

pub fn expand(input: &DeriveInput) -> Result<TokenStream> {
    implement(input, &named(&input.attrs)?)
}

/// `impl Shaped` for a type, of the crate at `core`.
pub fn implement(input: &DeriveInput, core: &Path) -> Result<TokenStream> {
    let of = match &input.data {
        Data::Enum(_) => Of::Enum,
        _ => Of::Struct,
    };
    let of = Serde::read(&input.attrs, of)?;
    let name = &input.ident;
    let shape = match &input.data {
        Data::Struct(data) => match &data.fields {
            Fields::Named(fields) => object(name, fields, &of, core)?,
            other => {
                let at = if other.is_empty() {
                    name.span()
                } else {
                    other.span()
                };
                return Err(Error::new(
                    at,
                    "Shaped takes a struct with named fields: write `impl Shaped` by hand for another",
                ));
            }
        },
        Data::Enum(data) => one_of(name, data, &of, core)?,
        Data::Union(data) => {
            return Err(Error::new(data.union_token.span, "a union has no JSON"));
        }
    };
    let shape = described(shape, &input.attrs);
    let read = readable(input, &of, core)?;
    let mut generics = input.generics.clone();
    for param in generics.type_params_mut() {
        param.bounds.push(parse_quote!(#core::Shaped));
    }
    let (params, arguments, bounds) = generics.split_for_impl();
    Ok(quote! {
        #[automatically_derived]
        impl #params #core::Shaped for #name #arguments #bounds {
            fn shape() -> #core::Shape {
                #core::__private::shape_of::<Self>(|| #shape)
            }
        }
        #read
    })
}

/// What a workflow document reads of the type: its fields, each a `Later`, in
/// a struct nobody names. A type that borrows is in no document.
fn readable(input: &DeriveInput, of: &Serde, core: &Path) -> Result<TokenStream> {
    if input.generics.lifetimes().next().is_some() {
        return Ok(TokenStream::new());
    }
    let name = &input.ident;
    let make = quote!(#core::document::make);
    let mut generics = input.generics.clone();
    for param in generics.type_params_mut() {
        param.bounds.push(parse_quote!('static));
    }
    let (params, arguments, bounds) = generics.split_for_impl();
    let told = quote! {
        #[automatically_derived]
        impl #params #make::accepts::Told for #name #arguments #bounds { type Read = Self; }
    };
    let Data::Struct(data) = &input.data else {
        return Ok(told);
    };
    let (mut fields, mut reads, mut names) = (Vec::new(), Vec::new(), Vec::new());
    for each in &data.fields {
        let said = Serde::read(&each.attrs, Of::Field)?;
        let Some(ident) = each.ident.as_ref().filter(|_| !said.skip) else {
            continue;
        };
        let plain = ident.unraw().to_string();
        let json = match (&said.rename, &of.rename_all) {
            (Some(name), _) => name.value(),
            (None, Some(case)) => field_in(case, plain.clone())?,
            (None, None) => plain.clone(),
        };
        let (vis, ty) = (&each.vis, &each.ty);
        let docs = each.attrs.iter().filter(|attr| attr.path().is_ident("doc"));
        fields.push(quote!(#(#docs)* #vis #ident: #core::document::Later<#ty>));
        reads.push(quote!(#ident: of.field(#json)));
        if plain != json {
            names.push(quote!(#plain => #json));
        }
    }
    let read = Ident::new(&format!("{}Read", name.unraw()), name.span());
    let types: Vec<_> = input
        .generics
        .type_params()
        .map(|param| &param.ident)
        .collect();
    Ok(quote! {
        #told
        const _: () = {
            #[doc(hidden)]
            #[allow(non_camel_case_types, missing_docs, missing_debug_implementations, dead_code)]
            pub struct #read #params #bounds {
                #(#fields,)*
                #[doc(hidden)]
                _of: ::core::marker::PhantomData<fn() -> (#(#types,)*)>,
            }
            #[automatically_derived]
            impl #params #make::written::Fields for #name #arguments #bounds {
                type Read = #read #arguments;
                fn read(of: &#make::written::Place<'_>) -> Self::Read {
                    let _ = &of;
                    #read { #(#reads,)* _of: ::core::marker::PhantomData }
                }
                fn json_name(field: &str) -> &str {
                    match field { #(#names,)* other => other }
                }
            }
        };
    })
}

fn object(name: &Ident, fields: &FieldsNamed, of: &Serde, core: &Path) -> Result<TokenStream> {
    // Nothing the author can name.
    let object = Ident::new("object", Span::mixed_site());
    let each = gather(fields.named.iter().map(|each| field(name, each, of, core)))?;
    let each = each.into_iter().flatten();
    let each = each.map(|(name, ty, shape, optional)| {
        quote! {
            let #object = if #optional || <#ty as #core::Shaped>::OPTIONAL {
                #object.optional(#name, #shape)
            } else {
                #object.required(#name, #shape)
            };
        }
    });
    let closed = (of.closed).then(|| quote!(let #object = #object.closed();));
    Ok(quote! {{
        let #object = #core::Shape::object();
        #(#each)*
        #closed
        #object.shape()
    }})
}

type Shaped<'a> = (String, &'a Type, TokenStream, bool);

/// A field's name in JSON, its type, its shape and whether `serde` has a
/// default for it. None for one that `serde` skips.
fn field<'a>(
    of_type: &Ident,
    field: &'a Field,
    of: &Serde,
    core: &Path,
) -> Result<Option<Shaped<'a>>> {
    let said = Serde::read(&field.attrs, Of::Field)?;
    if said.skip {
        return Ok(None);
    }
    let ty = &field.ty;
    ends(of_type, ty)?;
    let plain = field.ident.as_ref().expect("a named field").unraw();
    let plain = plain.to_string();
    let name = match (&said.rename, &of.rename_all) {
        (Some(name), _) => name.value(),
        (None, Some(case)) => field_in(case, plain)?,
        (None, None) => plain,
    };
    let shape = quote_spanned!(ty.span()=> <#ty as #core::Shaped>::shape());
    let shape = described(shape, &field.attrs);
    Ok(Some((name, ty, shape, said.default || of.default)))
}

/// Refuses a part of `of` that holds `of` again.
fn ends(of: &Ident, ty: &Type) -> Result<()> {
    match names_itself(of, ty.to_token_stream()) {
        Some(at) => Err(Error::new(
            at,
            format!("{of} holds itself, so its shape has no end: write `impl Shaped` by hand, with `Shape::any` where it comes again"),
        )),
        None => Ok(()),
    }
}

/// Where a type names `of` or `Self`, alone and not at the end of a path.
fn names_itself(of: &Ident, ty: TokenStream) -> Option<Span> {
    let mut after_colon = false;
    for token in ty {
        let found = match &token {
            TokenTree::Ident(name) if !after_colon => {
                (name == of || name == "Self").then(|| name.span())
            }
            TokenTree::Group(group) => names_itself(of, group.stream()),
            _ => None,
        };
        if found.is_some() {
            return found;
        }
        after_colon = matches!(&token, TokenTree::Punct(punct) if punct.as_char() == ':');
    }
    None
}

/// What a variant is in JSON: its name, and the shape of what it holds.
struct Variant<'a> {
    name: String,
    attrs: &'a [Attribute],
    held: Option<Holds<'a>>,
}

struct Holds<'a> {
    shape: TokenStream,
    /// The type, when the variant holds one value.
    one: Option<&'a Type>,
}

fn variant<'a>(
    of_type: &Ident,
    variant: &'a syn::Variant,
    of: &Serde,
    core: &Path,
) -> Result<Option<Variant<'a>>> {
    let said = Serde::read(&variant.attrs, Of::Variant)?;
    if said.skip {
        return Ok(None);
    }
    let plain = variant.ident.unraw().to_string();
    let name = match (&said.rename, &of.rename_all) {
        (Some(name), _) => name.value(),
        (None, Some(case)) => variant_in(case, plain)?,
        (None, None) => plain,
    };
    let held = match &variant.fields {
        Fields::Unit => None,
        Fields::Named(fields) => {
            let of = Serde {
                rename_all: said.rename_all.or_else(|| of.rename_all_fields.clone()),
                closed: of.closed,
                ..Serde::default()
            };
            let shape = object(of_type, fields, &of, core)?;
            Some(Holds { shape, one: None })
        }
        Fields::Unnamed(fields) if fields.unnamed.len() == 1 => {
            let field = &fields.unnamed[0];
            if let Some(attr) = field.attrs.iter().find(|a| a.path().is_ident("serde")) {
                return Err(Error::new(
                    attr.span(),
                    "Shaped cannot follow this serde attribute here: name the field, `{ .. }`",
                ));
            }
            let ty = &field.ty;
            ends(of_type, ty)?;
            let shape = quote_spanned!(ty.span()=> <#ty as #core::Shaped>::shape());
            let one = Some(ty);
            Some(Holds { shape, one })
        }
        Fields::Unnamed(fields) => {
            return Err(Error::new(
                fields.span(),
                "no shape says a list of so many values, each of its own type, which this variant \
                 is in JSON: name the fields, `{ .. }`, or have it hold one struct",
            ));
        }
    };
    let attrs = &variant.attrs;
    Ok(Some(Variant { name, attrs, held }))
}

fn one_of(name: &Ident, data: &DataEnum, of: &Serde, core: &Path) -> Result<TokenStream> {
    let each = data.variants.iter();
    let variants = gather(each.map(|each| variant(name, each, of, core)))?;
    let variants: Vec<_> = variants.into_iter().flatten().collect();
    if variants.is_empty() {
        return Err(Error::new(
            name.span(),
            "an enum without variants has no JSON",
        ));
    }
    if of.tag.is_none() && variants.iter().all(|variant| variant.held.is_none()) {
        let names = variants.iter().map(|variant| &variant.name);
        return Ok(quote!(#core::Shape::one_of([#(#names),*])));
    }
    let shapes = variants.iter().map(|variant| {
        let shape = in_tags(variant, of, core);
        described(shape, variant.attrs)
    });
    Ok(quote!(#core::Shape::any_of([#(#shapes),*])))
}

/// A variant as `serde` writes it, with its name where the enum says.
fn in_tags(variant: &Variant, of: &Serde, core: &Path) -> TokenStream {
    let Variant { name, held, .. } = variant;
    match (&of.tag, &of.content, held) {
        (None, _, None) => quote!(#core::Shape::one_of([#name])),
        (None, _, Some(Holds { shape, .. })) => {
            quote!(#core::Shape::object().required(#name, #shape).closed().shape())
        }
        (Some(tag), None, None) => {
            quote!(#core::Shape::object().required(#tag, #core::Shape::one_of([#name])).shape())
        }
        (Some(tag), None, Some(Holds { shape, .. })) => {
            quote!(#core::__private::tagged(&#shape, #tag, #name))
        }
        (Some(tag), Some(content), held) => {
            let tagged =
                quote!(#core::Shape::object().required(#tag, #core::Shape::one_of([#name])));
            let closed = of.closed.then(|| quote!(.closed()));
            let held = match held {
                None => quote!(optional(#content, #core::Shape::null())),
                Some(Holds { shape, one: None }) => quote!(required(#content, #shape)),
                Some(Holds {
                    shape,
                    one: Some(ty),
                }) => {
                    return quote! {
                        if <#ty as #core::Shaped>::OPTIONAL {
                            #tagged.optional(#content, #shape)
                        } else {
                            #tagged.required(#content, #shape)
                        }#closed.shape()
                    }
                }
            };
            quote!(#tagged.#held #closed.shape())
        }
    }
}

/// What `serde`'s attributes are written on.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Of {
    Struct,
    Enum,
    Variant,
    Field,
}

/// What of `serde`'s attributes a shape follows.
#[derive(Default)]
struct Serde {
    rename: Option<LitStr>,
    rename_all: Option<LitStr>,
    rename_all_fields: Option<LitStr>,
    tag: Option<LitStr>,
    content: Option<LitStr>,
    default: bool,
    closed: bool,
    skip: bool,
}

impl Serde {
    fn read(attrs: &[Attribute], of: Of) -> Result<Self> {
        let mut read = Self::default();
        for attr in attrs.iter().filter(|attr| attr.path().is_ident("serde")) {
            attr.parse_nested_meta(|meta| {
                let name = meta.path.get_ident().map(ToString::to_string);
                match name.as_deref().unwrap_or_default() {
                    "rename" if meta.input.peek(Token![=]) => {
                        read.rename = Some(meta.value()?.parse()?);
                    }
                    "rename_all" if meta.input.peek(Token![=]) => {
                        read.rename_all = Some(meta.value()?.parse()?);
                    }
                    "rename_all_fields" if of == Of::Enum && meta.input.peek(Token![=]) => {
                        read.rename_all_fields = Some(meta.value()?.parse()?);
                    }
                    "tag" if of == Of::Enum => read.tag = Some(meta.value()?.parse()?),
                    "content" if of == Of::Enum => read.content = Some(meta.value()?.parse()?),
                    "untagged" => {
                        return Err(meta.error(
                            "nothing in the JSON says which variant is meant, and a model sends \
                             one for another: name it by `#[serde(tag = \"..\")]`, or write \
                             `impl Shaped` by hand, with `Shape::any_of`",
                        ))
                    }
                    "default" => {
                        read.default = true;
                        if meta.input.peek(Token![=]) {
                            meta.value()?.parse::<LitStr>()?;
                        }
                    }
                    "deny_unknown_fields" => read.closed = true,
                    "skip" | "skip_deserializing" => read.skip = true,
                    // How it is written changes nothing a caller is told to
                    // send.
                    "skip_serializing" => {}
                    "skip_serializing_if" | "crate" | "bound" | "expecting" => {
                        meta.value()?.parse::<LitStr>()?;
                    }
                    _ => return Err(meta.error(
                        "Shaped cannot follow this serde attribute: write `impl Shaped` by hand",
                    )),
                }
                Ok(())
            })?;
        }
        Ok(read)
    }
}

/// `shape` with the doc comment as its description, when there is one.
fn described(shape: TokenStream, attrs: &[Attribute]) -> TokenStream {
    let text = doc(attrs);
    if text.is_empty() {
        shape
    } else {
        quote!(#shape.described(#text))
    }
}

/// The doc comment, each paragraph as one line. Empty when there is none.
pub fn doc(attrs: &[Attribute]) -> String {
    let written = attrs.iter().filter_map(|attr| match &attr.meta {
        Meta::NameValue(doc) if doc.path.is_ident("doc") => match &doc.value {
            Expr::Lit(ExprLit {
                lit: Lit::Str(text),
                ..
            }) => Some(text.value()),
            _ => None,
        },
        _ => None,
    });
    let mut paragraphs = vec![String::new()];
    for text in written {
        // `/** .. */` is one text, whose lines may begin with a star.
        let block = text.contains('\n');
        for line in text.lines() {
            let line = line.trim();
            let line = match line.strip_prefix('*') {
                Some(rest) if block => rest.trim(),
                _ => line,
            };
            let last = paragraphs.last_mut().expect("there is always one");
            match (line.is_empty(), last.is_empty()) {
                (true, true) => {}
                (true, false) => paragraphs.push(String::new()),
                (false, true) => last.push_str(line),
                (false, false) => {
                    last.push(' ');
                    last.push_str(line);
                }
            }
        }
        if text.is_empty() && paragraphs.last().is_some_and(|last| !last.is_empty()) {
            paragraphs.push(String::new());
        }
    }
    paragraphs.retain(|paragraph| !paragraph.is_empty());
    paragraphs.join("\n\n")
}

/// `serde`'s own rules, which take a field to be in `snake_case` and a variant
/// in `PascalCase`.
fn field_in(case: &LitStr, name: String) -> Result<String> {
    let pascal = |name: &str| {
        let words = name.split('_');
        words
            .map(|word| first(word, char::to_ascii_uppercase))
            .collect::<String>()
    };
    Ok(match case.value().as_str() {
        "lowercase" | "snake_case" => name,
        "UPPERCASE" | "SCREAMING_SNAKE_CASE" => name.to_ascii_uppercase(),
        "PascalCase" => pascal(&name),
        "camelCase" => first(&pascal(&name), char::to_ascii_lowercase),
        "kebab-case" => name.replace('_', "-"),
        "SCREAMING-KEBAB-CASE" => name.to_ascii_uppercase().replace('_', "-"),
        _ => return Err(no_case(case)),
    })
}

fn variant_in(case: &LitStr, name: String) -> Result<String> {
    let snake = |name: &str| {
        let mut snake = String::new();
        for (i, c) in name.char_indices() {
            if i > 0 && c.is_uppercase() {
                snake.push('_');
            }
            snake.push(c.to_ascii_lowercase());
        }
        snake
    };
    Ok(match case.value().as_str() {
        "PascalCase" => name,
        "lowercase" => name.to_ascii_lowercase(),
        "UPPERCASE" => name.to_ascii_uppercase(),
        "camelCase" => first(&name, char::to_ascii_lowercase),
        "snake_case" => snake(&name),
        "SCREAMING_SNAKE_CASE" => snake(&name).to_ascii_uppercase(),
        "kebab-case" => snake(&name).replace('_', "-"),
        "SCREAMING-KEBAB-CASE" => snake(&name).to_ascii_uppercase().replace('_', "-"),
        _ => return Err(no_case(case)),
    })
}

fn no_case(case: &LitStr) -> Error {
    Error::new(case.span(), format!("serde has no case {}", case.value()))
}

/// `word` with its first letter as `letter` makes it.
fn first(word: &str, letter: impl Fn(&char) -> char) -> String {
    let mut chars = word.chars();
    let first = chars.next().map(|c| letter(&c));
    first.into_iter().chain(chars).collect()
}
