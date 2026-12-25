//! The names of a module and of what is its own, as a kind spells them (§3.8).

/// A module's name: lowercase letters, digits and `-`, a letter first, and
/// none of the class names.
pub fn is_module_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !matches!(name, "intent" | "outcome" | "input")
}

/// The name of a module's event or op: a lowercase letter, then letters,
/// digits, `_` and `-`.
pub(super) fn is_local_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The two sides of a module's `<module>:<name>`.
pub(super) fn module_and_name(text: &str) -> Option<(&str, &str)> {
    let both = text.split_once(':');
    both.filter(|(module, name)| is_module_name(module) && is_local_name(name))
}

/// Whether it is `input.<module>:<name>`.
pub(super) fn is_module_input_kind(kind: &str) -> bool {
    let rest = kind.strip_prefix("input.");
    rest.and_then(module_and_name).is_some()
}
