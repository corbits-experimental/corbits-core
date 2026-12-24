//! Workflow documents, checked by the compiler.

use corbits_core_document::WorkflowDocument;
use proc_macro2::TokenStream;
use quote::quote;
use syn::{Error, LitStr, Result};

/// The error, in an expression that is still a document: what is done with it
/// is then no error besides, and nothing after it is said to be unreachable.
#[allow(
    clippy::needless_pass_by_value,
    reason = "as `unwrap_or_else` gives it"
)]
pub(crate) fn refused(why: Error) -> TokenStream {
    let errors = why.into_compile_error();
    quote!({
        #errors
        ::corbits_core::WorkflowDocument::__checked("")
    })
}

pub(crate) fn file(path: &LitStr) -> Result<TokenStream> {
    let read = quote!(::corbits_core::WorkflowDocument::__checked(
        ::core::include_str!(#path)
    ));
    // Where an editor has no file to say, the compiler checks later.
    let Some(here) = path.span().unwrap().local_file() else {
        return Ok(read);
    };
    let file = here.parent().unwrap_or(&here).join(path.value());
    let Ok(text) = std::fs::read_to_string(&file) else {
        // `include_str!` says what is wrong with the path.
        return Ok(read);
    };
    match text.parse::<WorkflowDocument>() {
        Ok(_) => Ok(read),
        Err(why) => {
            let name = file.display();
            let lines = why
                .problems()
                .iter()
                .map(|one| match (one.line, one.column) {
                    (Some(line), Some(column)) => {
                        format!("{name}:{line}:{column}: {}", one.message)
                    }
                    _ => format!("{name}: {}", one.message),
                });
            let lines: Vec<_> = lines.collect();
            Err(Error::new(path.span(), lines.join("\n")))
        }
    }
}
