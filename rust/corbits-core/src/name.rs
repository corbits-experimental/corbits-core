//! Names, patterns and access words: what a person types
//! to call a director, an executor or a pool, what covers names where
//! something is granted, and the `kind:value` words an access request holds.

use std::fmt;
use std::str::FromStr;

use crate::event::text::{checked_string, is_id};
use crate::event::Name;

/// Why a name, a pattern or a word is refused: the first that applies.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum NameReason {
    /// The value, or the part that must be a name, is empty.
    Empty,
    /// It is over 100 characters.
    TooLong,
    /// A `/` leads it, trails it or is doubled.
    EmptySegment,
    /// It holds a `*`, which only a pattern may.
    Wildcard,
    /// It holds an uppercase letter.
    Uppercase,
    /// It holds a character other than `a-z`, `0-9`, `-` and `/`.
    Character,
    /// A `*` is part of a segment, and not the whole of it.
    WildcardInSegment,
    /// A segment before the last is `*`.
    WildcardNotLast,
    /// A word has no `:`, so it says no kind.
    NoKind,
    /// A word's kind is not a lowercase letter and up to 31 more of `a-z`,
    /// `0-9` and `-`.
    Kind,
    /// A `run:` word's value is not an id.
    NotAnId,
}

impl NameReason {
    /// The reason as a refusal's code, `empty-segment`.
    pub fn code(self) -> &'static str {
        match self {
            NameReason::Empty => "empty",
            NameReason::TooLong => "too-long",
            NameReason::EmptySegment => "empty-segment",
            NameReason::Wildcard => "wildcard",
            NameReason::Uppercase => "uppercase",
            NameReason::Character => "character",
            NameReason::WildcardInSegment => "wildcard-in-segment",
            NameReason::WildcardNotLast => "wildcard-not-last",
            NameReason::NoKind => "no-kind",
            NameReason::Kind => "kind",
            NameReason::NotAnId => "not-an-id",
        }
    }

    fn says(self) -> &'static str {
        match self {
            NameReason::Empty => "it is empty",
            NameReason::TooLong => "it is over 100 characters",
            NameReason::EmptySegment => "it has an empty segment: a leading, trailing or doubled /",
            NameReason::Wildcard => "it holds a *, which only a pattern may",
            NameReason::Uppercase => "it holds an uppercase letter, and names are lowercase",
            NameReason::Character => "it holds a character other than a-z, 0-9, - and /",
            NameReason::WildcardInSegment => {
                "a * stands alone, as the whole pattern or its last segment (P/*)"
            }
            NameReason::WildcardNotLast => "only the last segment may be *",
            NameReason::NoKind => "it has no kind: a word is kind:value",
            NameReason::Kind => {
                "its kind is not a lowercase letter and up to 31 more of a-z, 0-9 and -"
            }
            NameReason::NotAnId => "its value is not an id: 1 to 128 letters, digits, _ and -",
        }
    }
}

/// The reason as a sentence says it: `it is empty`.
impl fmt::Display for NameReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.says())
    }
}

/// A `NameRefusal`: the reason, and a sentence a configuration error shows.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
#[non_exhaustive]
pub struct NameRefusal {
    /// What to branch on.
    pub reason: NameReason,
    /// What to show: the value, without a URL's user information, and why it
    /// is refused.
    pub message: String,
}

/// A word's own `@` names a pool, so a word is shown without what is before
/// it only when it is a URL.
fn shown(grammar: &str, value: &str) -> String {
    if grammar.starts_with("word") && !value.contains("://") {
        return value.to_string();
    }
    without_user_info(value)
}

/// `value` without a URL's user information, since a value put where a name
/// belongs may be an address with its password, and the message goes to
/// logs.
pub(crate) fn without_user_info(value: &str) -> String {
    let mut parts: Vec<&str> = value.split('@').collect();
    let host = parts.pop().unwrap_or_default();
    let kept = |part: &&str| format!("{}…@", &part[..part.rfind('/').map_or(0, |at| at + 1)]);
    parts.iter().map(kept).chain([host.to_string()]).collect()
}

fn refused(grammar: &str, value: &str, reason: NameReason) -> NameRefusal {
    let quoted = serde_json::to_string(&shown(grammar, value)).unwrap_or_default();
    NameRefusal {
        reason,
        message: format!("{quoted} is not a {grammar}: {}", reason.says()),
    }
}

const NAME_CHARACTERS: usize = 100;

// Length is judged last: a name that holds a character no name may is
// refused for that, however long, and once every character is ASCII its
// length in characters is its length in bytes.
fn name_reason(value: &str) -> Option<NameReason> {
    if value.is_empty() {
        return Some(NameReason::Empty);
    }
    if value.split('/').any(str::is_empty) {
        return Some(NameReason::EmptySegment);
    }
    if value.contains('*') {
        return Some(NameReason::Wildcard);
    }
    if value.chars().any(|c| c.is_ascii_uppercase()) {
        return Some(NameReason::Uppercase);
    }
    let allowed = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'/';
    if !value.bytes().all(allowed) {
        return Some(NameReason::Character);
    }
    (value.len() > NAME_CHARACTERS).then_some(NameReason::TooLong)
}

fn pattern_reason(value: &str) -> Option<NameReason> {
    if value == "*" {
        return None;
    }
    let segments: Vec<&str> = value.split('/').collect();
    let Some(at) = segments.iter().position(|s| s.contains('*')) else {
        return name_reason(value);
    };
    if segments[at] != "*" {
        return Some(NameReason::WildcardInSegment);
    }
    if at != segments.len() - 1 {
        return Some(NameReason::WildcardNotLast);
    }
    let under = segments[..at].join("/");
    if under.is_empty() {
        Some(NameReason::EmptySegment)
    } else {
        name_reason(&under)
    }
}

/// Whether `value` is a name.
pub fn is_name(value: &str) -> bool {
    name_reason(value).is_none()
}

/// Why `value` is no name, or `None` when it is one.
pub fn name_refusal(value: &str) -> Option<NameRefusal> {
    name_reason(value).map(|reason| refused("name", value, reason))
}

/// Whether `value` is a pattern over names.
pub fn is_pattern(value: &str) -> bool {
    pattern_reason(value).is_none()
}

/// Why `value` is no pattern over names, or `None` when it is one.
pub fn pattern_refusal(value: &str) -> Option<NameRefusal> {
    pattern_reason(value).map(|reason| refused("pattern", value, reason))
}

/// Whether `pattern` covers `name`: `*` every name, a name itself, `P/*`
/// every name strictly under `P`. A refused pattern or name is covered by
/// nothing.
pub fn match_name(pattern: &str, name: &str) -> bool {
    if !is_name(name) || !is_pattern(pattern) {
        return false;
    }
    if pattern == "*" {
        return true;
    }
    match pattern.strip_suffix('*') {
        Some(under) if pattern.ends_with("/*") => name.starts_with(under),
        _ => pattern == name,
    }
}

checked_string!(
    /// What a grant covers names with: `*` every name, a name itself, or
    /// `P/*` every name strictly under `P`.
    NamePattern,
    "a pattern must be *, a name, or a name and /*",
    is_pattern
);

impl NamePattern {
    /// Whether the pattern covers `name`. `P/*` does not cover `P` itself.
    pub fn covers(&self, name: &Name) -> bool {
        match_name(self.as_str(), name.as_str())
    }
}

checked_string!(
    /// What a grant covers access words with: `*` every word, or a kind and
    /// a pattern over its values, `director:acme/*@pool`. A director pattern
    /// without `@` covers only words without a pool.
    WordPattern,
    "a word pattern must be * or kind:pattern",
    |value| word_reason(value, true).is_none()
);

impl WordPattern {
    /// Whether the pattern covers `word`, by its kind, its value and its pool.
    pub fn covers(&self, word: &Word) -> bool {
        covers_word(self.as_str(), word)
    }
}

/// An access word read: `kind:value`, and a director word's pool. It is
/// made by parsing one.
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[non_exhaustive]
pub struct Word {
    /// What the word names, before its first `:`: `agent`, `director`, `tool`.
    pub kind: String,
    /// What follows the `:`, less a director's pool.
    pub value: String,
    /// The pool of a `director:<name>@<pool>`; absent for a word that says
    /// none, and for every other kind.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool: Option<String>,
}

impl fmt::Display for Word {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.kind, self.value)?;
        match &self.pool {
            Some(pool) => write!(f, "@{pool}"),
            None => Ok(()),
        }
    }
}

impl FromStr for Word {
    type Err = NameRefusal;
    fn from_str(value: &str) -> Result<Self, NameRefusal> {
        parse_word(value)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Holds {
    Name,
    Pooled,
    Id,
    Opaque,
}

fn holds(kind: &str) -> Holds {
    match kind {
        "director" => Holds::Pooled,
        "agent" | "workflow" => Holds::Name,
        "run" => Holds::Id,
        _ => Holds::Opaque,
    }
}

fn split(word: &str) -> Option<Word> {
    let (kind, rest) = word.split_once(':')?;
    let pooled = (holds(kind) == Holds::Pooled)
        .then(|| rest.split_once('@'))
        .flatten();
    Some(match pooled {
        Some((value, pool)) => Word {
            kind: kind.into(),
            value: value.into(),
            pool: Some(pool.into()),
        },
        None => Word {
            kind: kind.into(),
            value: rest.into(),
            pool: None,
        },
    })
}

fn is_kind(kind: &str) -> bool {
    let bytes = kind.as_bytes();
    (1..=32).contains(&bytes.len())
        && bytes[0].is_ascii_lowercase()
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn value_reason(of: Holds, value: &str, pattern: bool) -> Option<NameReason> {
    if matches!(of, Holds::Name | Holds::Pooled) {
        return if pattern {
            pattern_reason(value)
        } else {
            name_reason(value)
        };
    }
    if pattern && value == "*" {
        return None;
    }
    if value.is_empty() {
        return Some(NameReason::Empty);
    }
    if value.contains('*') {
        return Some(if pattern {
            NameReason::WildcardInSegment
        } else {
            NameReason::Wildcard
        });
    }
    (of == Holds::Id && !is_id(value)).then_some(NameReason::NotAnId)
}

fn word_reason(value: &str, pattern: bool) -> Option<NameReason> {
    if pattern && value == "*" {
        return None;
    }
    let Some(word) = split(value) else {
        return Some(NameReason::NoKind);
    };
    if !is_kind(&word.kind) {
        return Some(NameReason::Kind);
    }
    value_reason(holds(&word.kind), &word.value, pattern).or_else(|| {
        (word.pool.as_deref()).and_then(|pool| value_reason(Holds::Name, pool, pattern))
    })
}

/// `parseWord`: a word read as `{ kind, value, pool? }`.
///
/// # Errors
///
/// For text that is no word, with the first [`NameReason`] that applies.
pub fn parse_word(value: &str) -> Result<Word, NameRefusal> {
    match (word_reason(value, false), split(value)) {
        (None, Some(word)) => Ok(word),
        (reason, _) => Err(refused("word", value, reason.unwrap_or(NameReason::NoKind))),
    }
}

/// Why `value` is no pattern over access words, or `None` when it is one.
pub fn word_pattern_refusal(value: &str) -> Option<NameRefusal> {
    word_reason(value, true).map(|reason| refused("word pattern", value, reason))
}

/// Whether a word pattern covers a word. A director pattern without `@`
/// covers only words without a pool.
pub fn match_word(pattern: &str, word: &str) -> bool {
    let Ok(word) = parse_word(word) else {
        return false;
    };
    word_reason(pattern, true).is_none() && covers_word(pattern, &word)
}

fn covers_word(pattern: &str, word: &Word) -> bool {
    if pattern == "*" {
        return true;
    }
    let Some(wanted) = split(pattern).filter(|wanted| wanted.kind == word.kind) else {
        return false;
    };
    match holds(&word.kind) {
        Holds::Opaque | Holds::Id => wanted.value == "*" || wanted.value == word.value,
        Holds::Name | Holds::Pooled => {
            match_name(&wanted.value, &word.value)
                && match (&wanted.pool, &word.pool) {
                    (None, pool) => pool.is_none(),
                    (Some(wanted), Some(pool)) => match_name(wanted, pool),
                    (Some(_), None) => false,
                }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_cover_what_is_under_them() {
        let pattern: NamePattern = "acme/*".parse().unwrap();
        assert!(pattern.covers(&Name::new("acme/coder").unwrap()));
        assert!(!pattern.covers(&Name::new("acme").unwrap()));
        assert!("Acme/*".parse::<NamePattern>().is_err());

        let word: Word = "director:acme/coder@fast".parse().unwrap();
        assert_eq!(word.to_string(), "director:acme/coder@fast");
        let covers = |pattern: &str| WordPattern::new(pattern).unwrap().covers(&word);
        assert!(covers("*"));
        assert!(covers("director:acme/*@*"));
        assert!(!covers("director:acme/*"));
        assert!(!covers("agent:*"));
        assert!(WordPattern::new("acme/*").is_err());
    }

    #[test]
    fn a_refusal_is_an_error() {
        let refusal: Box<dyn std::error::Error> = "x".parse::<Word>().unwrap_err().into();
        assert!(refusal
            .to_string()
            .contains(&NameReason::NoKind.to_string()));
    }
}
