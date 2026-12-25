//! Strings the format constrains: each is checked where it is parsed, so a
//! value of one of these types is always well-formed.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};

use super::module_names::{is_local_name, is_module_input_kind, is_module_name};
use crate::in_words::debug_in_words;
use crate::name::without_user_info;

/// A string is not one the format takes. The refused value is shown short
/// and without the user information of a URL, since it may be an address put
/// in the wrong place and the message goes to logs.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{expected}, got {shown:?}")]
pub struct InvalidText {
    expected: &'static str,
    shown: String,
}

debug_in_words!(InvalidText);

/// The most characters of a refused value its error holds.
const SHOWN_CHARACTERS: usize = 80;

impl InvalidText {
    pub(crate) fn new(expected: &'static str, value: &str) -> Self {
        let mut shown = without_user_info(value);
        if let Some((end, _)) = shown.char_indices().nth(SHOWN_CHARACTERS) {
            shown.truncate(end);
            shown.push('…');
        }
        Self { expected, shown }
    }

    /// What the string must be.
    pub fn expected(&self) -> &'static str {
        self.expected
    }
}

/// Declares a string the format constrains, checked by `$check` wherever it
/// is made or read, and read as a `&str` everywhere else.
///
/// `checked_string!(/** An id. */ Id, "an id must be ...", is_id);` expands
/// to `pub struct Id(String)` with `Id::new(value) -> Result<Id, InvalidText>`,
/// `as_str`, `into_string`, the conversions from and to strings, and serde
/// that writes the string and reads it through `new`.
macro_rules! checked_string {
    ($(#[$doc:meta])* $name:ident, $expected:literal, $check:expr) => {
        $(#[$doc])*
        #[derive(Clone, PartialEq, Eq, Hash, serde::Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        /// The text in quotes: what type it is says nothing to who reads it.
        impl std::fmt::Debug for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                std::fmt::Debug::fmt(&self.0, f)
            }
        }

        impl $name {
            /// `value`, checked.
            ///
            /// # Errors
            ///
            /// For text that is not of the form the type is described by.
            pub fn new(
                value: impl Into<String>,
            ) -> Result<Self, $crate::event::text::InvalidText> {
                let value = value.into();
                let check: fn(&str) -> bool = $check;
                if check(&value) {
                    Ok(Self(value))
                } else {
                    Err($crate::event::text::InvalidText::new($expected, &value))
                }
            }

            /// The text, as it was given.
            pub fn as_str(&self) -> &str {
                &self.0
            }

            /// The text, without copying it.
            pub fn into_string(self) -> String {
                self.0
            }
        }

        impl std::ops::Deref for $name {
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

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl std::str::FromStr for $name {
            type Err = $crate::event::text::InvalidText;
            fn from_str(value: &str) -> Result<Self, Self::Err> {
                Self::new(value)
            }
        }

        impl TryFrom<String> for $name {
            type Error = $crate::event::text::InvalidText;
            fn try_from(value: String) -> Result<Self, Self::Error> {
                Self::new(value)
            }
        }

        impl TryFrom<&str> for $name {
            type Error = $crate::event::text::InvalidText;
            fn try_from(value: &str) -> Result<Self, Self::Error> {
                Self::new(value)
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> String {
                value.0
            }
        }

        impl PartialEq<str> for $name {
            fn eq(&self, other: &str) -> bool {
                self.0 == other
            }
        }

        impl PartialEq<&str> for $name {
            fn eq(&self, other: &&str) -> bool {
                self.0 == *other
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(
                deserializer: D,
            ) -> Result<Self, D::Error> {
                let value = <String as serde::Deserialize>::deserialize(deserializer)?;
                Self::new(value).map_err(serde::de::Error::custom)
            }
        }
    };
}

pub(crate) use checked_string;

/// Orders each type by its text, for a map's keys and a stable listing.
macro_rules! ordered_by_text {
    ($($name:ident),+ $(,)?) => {$(
        impl PartialOrd for $name {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }

        impl Ord for $name {
            fn cmp(&self, other: &Self) -> Ordering {
                self.0.cmp(&other.0)
            }
        }
    )+};
}

// Not `IsoTime`: a fraction is optional, so the order of the text is not
// the order of the instants.
ordered_by_text!(
    Id, Name, ModuleName, Principal, NonEmpty, InputId, MessageId, BlobName, MediaType, LabelName,
    LabelValue, LocalName,
);

checked_string!(
    /// An id: 1 to 128 of `A-Z a-z 0-9 _ -`. Every id is of this one type,
    /// be it a run's, a step's, a timer's, a gate's, an intent's or a
    /// sidecar's; the field that holds it says which.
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
    is_module_name
);

checked_string!(
    /// The name of a module's event or op, after the `:` of its kind: a
    /// lowercase letter, then letters, digits, `_` and `-`.
    LocalName,
    "a module's event or op must be a lowercase letter, then letters, digits, _ and -",
    is_local_name
);

checked_string!(
    /// The kind of a module's input, `input.<module>:<name>`.
    ModuleInputKind,
    "a module input's kind must be input.<module>:<name>",
    is_module_input_kind
);

checked_string!(
    /// A UTC instant, `YYYY-MM-DDTHH:MM:SS[.fraction]Z` (§2.1). Two are
    /// equal when they are spelled alike, and the type has no order:
    /// compare instants by [`instant_ms`](crate::time::instant_ms). The
    /// spelling is checked and not the calendar, as every reader of the
    /// format does, so month 13 is taken and names no instant.
    IsoTime,
    "a time must be YYYY-MM-DDTHH:MM:SS[.fraction]Z",
    is_iso_time
);

checked_string!(
    /// The id of who acts, as the node authenticated them: 1 to 256
    /// characters.
    Principal,
    "a principal must be 1 to 256 characters",
    |s| (1..=256).contains(&s.chars().count())
);

checked_string!(
    /// A label's value: 1 to 256 characters.
    LabelValue,
    "a label's value must be 1 to 256 characters",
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

/// Every id of a run's is one a message may go by.
impl From<Id> for MessageId {
    fn from(id: Id) -> Self {
        Self(id.0)
    }
}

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
pub(crate) fn is_javascript_space(c: char) -> bool {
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

pub(crate) fn is_id(s: &str) -> bool {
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

/// The most labels a run's starter gives it.
pub const MAX_LABELS: usize = 16;

/// What a run is for: names, each with a value. A starter gives at most
/// [`MAX_LABELS`], and the node adds its own `run.root`, so a run holds at
/// most one more.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Labels(BTreeMap<LabelName, LabelValue>);

/// More labels than a run may hold.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("a run takes at most {max} labels, not {0}", max = MAX_LABELS + 1)]
pub struct TooManyLabels(usize);

debug_in_words!(TooManyLabels);

impl Labels {
    /// The labels given, the last of those of one name.
    ///
    /// # Errors
    ///
    /// For more than [`MAX_LABELS`] and the node's own.
    pub fn new(
        labels: impl IntoIterator<Item = (LabelName, LabelValue)>,
    ) -> Result<Self, TooManyLabels> {
        let labels: BTreeMap<_, _> = labels.into_iter().collect();
        if labels.len() > MAX_LABELS + 1 {
            return Err(TooManyLabels(labels.len()));
        }
        Ok(Self(labels))
    }

    /// The value of the label `name`, when the run has it.
    pub fn get(&self, name: &str) -> Option<&LabelValue> {
        self.0.get(name)
    }

    /// Every label, in the order of their names.
    pub fn iter(&self) -> std::collections::btree_map::Iter<'_, LabelName, LabelValue> {
        self.0.iter()
    }

    /// How many labels there are.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Whether there is none.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<'a> IntoIterator for &'a Labels {
    type Item = (&'a LabelName, &'a LabelValue);
    type IntoIter = std::collections::btree_map::Iter<'a, LabelName, LabelValue>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl<'de> Deserialize<'de> for Labels {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let labels = BTreeMap::<LabelName, LabelValue>::deserialize(deserializer)?;
        Self::new(labels).map_err(serde::de::Error::custom)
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

    #[test]
    fn a_refusal_repeats_no_password_and_no_long_value() {
        let refused = Name::new("postgres://admin:hunter2@db/prod").unwrap_err();
        for shown in [refused.to_string(), format!("{refused:?}")] {
            assert!(!shown.contains("hunter2"), "{shown}");
            assert!(shown.contains("postgres://…@db/prod"), "{shown}");
        }
        let long = MessageId::new("< ".repeat(100_000)).unwrap_err();
        assert!(long.to_string().len() < 300);
    }

    #[test]
    fn converts_from_and_to_strings() {
        let id: Id = "run-1".parse().unwrap();
        assert_eq!(id, "run-1");
        assert_eq!(Id::try_from("run-1".to_string()), Ok(id.clone()));
        assert_eq!(String::from(id), "run-1");
        assert!("a:b".parse::<Id>().is_err());
    }

    #[test]
    fn labels_are_made_up_to_the_limit() {
        let label = |i: usize| {
            let name = LabelName::new(format!("n{i}")).unwrap();
            (name, LabelValue::new("v").unwrap())
        };
        let labels = Labels::new((0..=MAX_LABELS).map(label)).unwrap();
        assert_eq!(labels.len(), 17);
        assert_eq!(labels.get("n3").map(LabelValue::as_str), Some("v"));
        assert!(Labels::new((0..18).map(label)).is_err());
    }
}
