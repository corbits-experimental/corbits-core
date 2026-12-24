//! How the crate's errors print by `{:?}`: `main` shows an `Err` by its
//! `Debug`, and it is the words that say what to do.

use std::error::Error;
use std::fmt;

use crate::event::Failure;

/// The words of an error, and of what caused it where they do not say so.
pub(crate) fn in_words(f: &mut fmt::Formatter<'_>, error: &dyn Error) -> fmt::Result {
    f.write_str(&Failure::caused_by("", error).message)
}

/// Prints errors by `{:?}` in words. Not for one whose words leave out what a
/// program reads of it, such as a code: that writes its `Debug` itself.
macro_rules! debug_in_words {
    ($($error:ty),+ $(,)?) => {$(
        /// In words, as it is displayed. The text is for people, and may
        /// change in any release.
        impl std::fmt::Debug for $error {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                crate::in_words::in_words(f, self)
            }
        }
    )+};
}
pub(crate) use debug_in_words;

/// Prints a type by `{:?}` as these of its fields, and says that it has more.
/// What is left out may be a secret, or what a user said, so name a field
/// only when anyone may read it.
macro_rules! shows {
    ($(#[$doc:meta])* $type:ident { $($field:ident),* $(,)? }) => {
        $(#[$doc])*
        impl std::fmt::Debug for $type {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.debug_struct(stringify!($type))
                    $(.field(stringify!($field), &self.$field))*
                    .finish_non_exhaustive()
            }
        }
    };
}
pub(crate) use shows;
