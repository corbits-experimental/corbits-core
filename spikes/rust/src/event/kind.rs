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
        pub enum $name {
            $($variant($data),)+
        }

        impl $name {
            /// Every kind of the table, as the log spells it.
            pub const KINDS: &'static [&'static str] = &[$($kind),+];

            pub fn kind(&self) -> &'static str {
                match self {
                    $(Self::$variant(_) => $kind,)+
                }
            }

            /// Reads `data` as the data of `kind`, or `None` for a kind that
            /// is not in the table.
            pub fn from_data(
                kind: &str,
                data: serde_json::Value,
            ) -> Option<Result<Self, $crate::event::issues::Issues>> {
                match kind {
                    $($kind => Some($crate::event::issues::read(data).map(Self::$variant)),)+
                    _ => None,
                }
            }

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Decision,
    Intent,
    Outcome,
    Input,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KindOf<'a> {
    Kernel(Class),
    Module {
        class: Class,
        module: &'a str,
        name: &'a str,
    },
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

fn is_local_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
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
