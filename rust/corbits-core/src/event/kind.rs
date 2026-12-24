//! The kind grammar (§3, §3.8): what class a kind is, and whether it is the
//! kernel's or a module's.

use super::{Decision, Input, Op};

/// Declares the kernel kinds of one class: an enum with a variant per kind
/// holding its `data`, the kinds' names, and reading and writing a kind's
/// data by its name. One row per kind, as §3 lists them.
///
/// ```text
/// kernel_kinds! {
///     /// A decision.
///     pub enum Decision {
///         "run.started" => RunStarted(RunStarted),
///     }
/// }
/// ```
///
/// expands to `pub enum Decision { RunStarted(RunStarted) }` with
/// `Decision::KINDS == ["run.started"]`, `kind()` the name of a value's kind,
/// `from_data("run.started", data)` reading `data` as a `RunStarted`
/// (`None` for a name not in the table) and `data()` writing it back.
macro_rules! kernel_kinds {
    (
        $(#[$doc:meta])*
        pub enum $name:ident {
            $($kind:literal => $variant:ident($data:ty),)+
        }
    ) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq)]
        #[non_exhaustive]
        pub enum $name {
            $(
                #[doc = concat!("`", $kind, "`, with its `data`.")]
                $variant($data),
            )+
        }

        impl $name {
            /// Every kind of the table, as the log spells it.
            pub const KINDS: &'static [&'static str] = &[$($kind),+];

            /// The kind, as the log spells it.
            pub fn kind(&self) -> &'static str {
                match self {
                    $(Self::$variant(_) => $kind,)+
                }
            }

            /// Reads `data` as the data of `kind`, or `None` for a kind that
            /// is not in the table.
            pub(crate) fn from_data(
                kind: &str,
                data: &serde_json::Value,
            ) -> Option<Result<Self, $crate::event::issues::Issues>> {
                match kind {
                    $($kind => Some($crate::event::issues::read(data).map(Self::$variant)),)+
                    _ => None,
                }
            }

            /// The event's `data`, as the log holds it.
            pub fn data(&self) -> serde_json::Value {
                let data = match self {
                    $(Self::$variant(data) => serde_json::to_value(data),)+
                };
                data.expect("a protocol shape is always JSON")
            }
        }
    };
}

pub(super) use kernel_kinds;

/// The four classes of event, which the format fixes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Class {
    /// What the run decided.
    Decision,
    /// What is about to be asked of a port.
    Intent,
    /// What the port answered.
    Outcome,
    /// What reached the run from outside it.
    Input,
}

/// What a kind is, read by the grammar alone.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum KindOf<'a> {
    /// One of the kernel's own.
    Kernel(Class),
    /// A module's, `<module>:<name>` after its class.
    Module {
        /// The class its prefix says; a decision's has none.
        class: Class,
        /// The module's name, before the `:`.
        module: &'a str,
        /// The event's or the op's name, after the `:`.
        name: &'a str,
    },
    /// Neither, so no event of this format has it.
    Unknown,
}

/// `classifyKind`: the one reading of the grammar.
pub fn classify(kind: &str) -> KindOf<'_> {
    if Decision::KINDS.contains(&kind) {
        return KindOf::Kernel(Class::Decision);
    }
    if Input::KINDS.contains(&kind) {
        return KindOf::Kernel(Class::Input);
    }
    let (class, rest) = [
        ("intent.", Class::Intent),
        ("outcome.", Class::Outcome),
        ("input.", Class::Input),
    ]
    .into_iter()
    .find_map(|(prefix, class)| Some((class, kind.strip_prefix(prefix)?)))
    .unwrap_or((Class::Decision, kind));
    if let Some((module, name)) = rest.split_once(':') {
        return if is_module_name(module) && is_local_name(name) {
            KindOf::Module {
                class,
                module,
                name,
            }
        } else {
            KindOf::Unknown
        };
    }
    match class {
        Class::Intent | Class::Outcome if Op::parse(rest).is_some() => KindOf::Kernel(class),
        _ => KindOf::Unknown,
    }
}

/// A module's name: lowercase letters, digits and `-`, a letter first, and
/// none of the class names.
pub fn is_module_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !matches!(name, "intent" | "outcome" | "input")
}

pub(super) fn is_local_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The name a run awaits a signal under while it waits for a message, as it
/// awaits a module's input under the input's kind.
pub const MESSAGE_AWAITED: &str = "input.message";

/// Why `signal_name` is no signal's to have, when it is not: it would pass
/// for what a run awaits under that name.
pub(crate) fn signal_name_problem(signal_name: &str) -> Option<String> {
    let taken = match signal_name {
        MESSAGE_AWAITED => "awaits a message",
        name if awaits_input(name) => "is a module input's kind",
        _ => return None,
    };
    Some(format!(
        "input.signal named {signal_name}: that name {taken}"
    ))
}

/// `awaitsInput`: whether a wait's signal name is a module input's kind.
pub fn awaits_input(signal_name: &str) -> bool {
    matches!(
        classify(signal_name),
        KindOf::Module {
            class: Class::Input,
            ..
        }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_grammar() {
        let module = |class, module, name| KindOf::Module {
            class,
            module,
            name,
        };
        let cases = [
            ("checkpoint", KindOf::Kernel(Class::Decision)),
            ("input.timer", KindOf::Kernel(Class::Input)),
            ("intent.tools.run", KindOf::Kernel(Class::Intent)),
            ("outcome.tools.nope", KindOf::Unknown),
            (
                "intent.payments:charge",
                module(Class::Intent, "payments", "charge"),
            ),
            ("input:x", KindOf::Unknown),
            ("orders:placed", module(Class::Decision, "orders", "placed")),
            ("run.paused", KindOf::Unknown),
        ];
        for (kind, expected) in cases {
            assert_eq!(classify(kind), expected, "{kind}");
        }
        assert!(awaits_input("input.payments:paid"));
        assert!(!awaits_input("payments:paid"));
    }
}
