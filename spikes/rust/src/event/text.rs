//! Strings the format constrains: each is checked where it is parsed, so a
//! value of one of these types is always well-formed.

use std::collections::BTreeMap;
use std::fmt;
use std::ops::Deref;

use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, thiserror::Error)]
#[error("{what}, got {value:?}")]
pub struct InvalidText {
    what: &'static str,
    value: String,
}

/// Declares a string the format constrains, checked by `$check` wherever it
/// is made or read, and read as a `&str` everywhere else.
///
/// `checked_string!(/** An id. */ Id, "an id must be ...", is_id);` expands
/// to `pub struct Id(String)` with `Id::new(value) -> Result<Id, InvalidText>`,
/// `as_str`, `Deref<Target = str>`, `Borrow<str>`, `Display`, and serde that
/// writes the string and reads it through `new`.
macro_rules! checked_string {
    ($(#[$doc:meta])* $name:ident, $what:literal, $check:expr) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            pub fn new(value: impl Into<String>) -> Result<Self, InvalidText> {
                let value = value.into();
                let check: fn(&str) -> bool = $check;
                if check(&value) {
                    Ok(Self(value))
                } else {
                    Err(InvalidText { what: $what, value })
                }
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl Deref for $name {
            type Target = str;
            fn deref(&self) -> &str {
                &self.0
            }
        }

        impl std::borrow::Borrow<str> for $name {
            fn borrow(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                Self::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
            }
        }
    };
}

checked_string!(
    /// Every id of §1: `[A-Za-z0-9_-]{1,128}`.
    Id,
    "an id must be 1 to 128 letters, digits, \"_\" or \"-\"",
    is_id
);

checked_string!(
    /// A name (§1): segments of `[a-z0-9-]+` joined by `/`, 1 to 100
    /// characters. A director's ref, an executor's id, a pool.
    Name,
    "a name must be segments of lowercase letters, digits and - joined by /, 1 to 100 characters",
    crate::name::is_name
);

checked_string!(
    /// A module's name (§3.8): lowercase letters, digits and `-`, a letter
    /// first, and none of the class names.
    ModuleName,
    "a module name must be lowercase letters, digits and -, a letter first, and not intent, outcome or input",
    super::kind::is_module_name
);

checked_string!(
    /// A UTC instant, `YYYY-MM-DDTHH:MM:SS[.fraction]Z` (§2.1).
    IsoTime,
    "a time must be YYYY-MM-DDTHH:MM:SS[.fraction]Z",
    is_iso_time
);

checked_string!(
    /// A principal id, or a label's value: 1 to 256 characters.
    Principal,
    "must be 1 to 256 characters",
    |s| (1..=256).contains(&s.chars().count())
);

checked_string!(
    /// A string the format requires to be non-empty.
    NonEmpty,
    "must not be empty",
    |s| !s.is_empty()
);

checked_string!(
    /// An input's id: any string but the empty one (§3.6).
    InputId,
    "an input id must not be empty",
    |s| !s.is_empty()
);

checked_string!(
    /// A bare message id: no angle brackets and no white space as
    /// JavaScript's `\s` reads it.
    MessageId,
    "a message id must have no \"<\", \">\" or white space",
    |s| !s.is_empty() && !s.chars().any(|c| matches!(c, '<' | '>') || is_javascript_space(c))
);

checked_string!(
    /// The name of a blob: `sha256-` and 64 lowercase hex digits.
    BlobName,
    "a blob name must be sha256- and 64 lowercase hex digits",
    |s| s.strip_prefix("sha256-").is_some_and(|hex| {
        hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
);

checked_string!(
    /// A media type, `type/subtype`, each a letter or digit then up to 126
    /// of RFC 6838's restricted name characters.
    MediaType,
    "a media type must be type/subtype",
    |s| s.split_once('/').is_some_and(|(kind, sub)| is_media_name(kind) && is_media_name(sub))
);

checked_string!(
    /// A label's name: 1 to 64 letters, digits, `.`, `_` or `-`.
    LabelName,
    "a label name must be 1 to 64 letters, digits, \".\", \"_\" or \"-\"",
    |s| (1..=64).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
);

/// JavaScript's `\s`: Rust's `char::is_whitespace` differs on U+0085 and
/// U+FEFF.
fn is_javascript_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn is_media_name(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=127).contains(&b.len())
        && b[0].is_ascii_alphanumeric()
        && b[1..]
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(c))
}

fn is_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_iso_time(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |range: std::ops::Range<usize>| {
        b.get(range)
            .is_some_and(|d| d.iter().all(u8::is_ascii_digit))
    };
    let fixed = b.len() >= 20
        && digits(0..4)
        && b[4] == b'-'
        && digits(5..7)
        && b[7] == b'-'
        && digits(8..10)
        && b[10] == b'T'
        && digits(11..13)
        && b[13] == b':'
        && digits(14..16)
        && b[16] == b':'
        && digits(17..19);
    if !fixed || b.last() != Some(&b'Z') {
        return false;
    }
    match &b[19..b.len() - 1] {
        [] => true,
        [b'.', fraction @ ..] => !fraction.is_empty() && fraction.iter().all(u8::is_ascii_digit),
        _ => false,
    }
}

/// What a run is for: up to 16 names, each to a value of 1 to 256 characters,
/// and beside them the node's `run.root`, which counts toward no limit.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Labels(BTreeMap<LabelName, Principal>);

impl Labels {
    pub fn iter(&self) -> impl Iterator<Item = (&LabelName, &Principal)> {
        self.0.iter()
    }
}

impl<'de> Deserialize<'de> for Labels {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let labels = BTreeMap::<LabelName, Principal>::deserialize(deserializer)?;
        if labels.len() > 17 {
            return Err(serde::de::Error::custom(format!(
                "a run takes at most 17 labels, not {}",
                labels.len()
            )));
        }
        Ok(Self(labels))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_spelled_one_way() {
        assert!(IsoTime::new("2026-11-24T10:00:00.000Z").is_ok());
        assert!(IsoTime::new("2026-11-24T10:00:00Z").is_ok());
        assert!(IsoTime::new("2026-11-24T10:00:00.Z").is_err());
        assert!(IsoTime::new("2026-11-24T10:00:00.000+00:00").is_err());
        assert!(IsoTime::new("2026-11-24 10:00:00Z").is_err());
    }

    #[test]
    fn ids_keep_to_their_character_set() {
        assert!(Id::new("run-1_A").is_ok());
        assert!(Id::new("").is_err());
        assert!(Id::new("a:b").is_err());
        assert!(Id::new("x".repeat(129)).is_err());
    }
}
