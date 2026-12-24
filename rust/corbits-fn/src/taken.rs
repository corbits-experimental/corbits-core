//! The names a function cannot be exported under. An exported function is a
//! symbol of the library, so one named as something the library itself calls
//! takes its place, and what is built then does not load or runs wrong.

/// C's maths, which Rust's calls by these names, each also with the suffix
/// `f` or `f128`: `f64::powf` is a call of `pow`.
const MATHS: [&str; 42] = [
    "acos",
    "asin",
    "atan",
    "atan2",
    "cbrt",
    "ceil",
    "copysign",
    "cos",
    "cosh",
    "erf",
    "erfc",
    "exp",
    "exp2",
    "expm1",
    "fabs",
    "fdim",
    "floor",
    "fma",
    "fmax",
    "fmaximum",
    "fmin",
    "fminimum",
    "fmod",
    "hypot",
    "ldexp",
    "lgamma_r",
    "lgammaf_r",
    "log",
    "log10",
    "log1p",
    "log2",
    "pow",
    "rint",
    "round",
    "roundeven",
    "sin",
    "sinh",
    "sqrt",
    "tan",
    "tanh",
    "tgamma",
    "trunc",
];

/// The ABI's own, and what compiled code moves and compares memory with.
const OTHERS: [&str; 8] = [
    "alloc",
    "trap_message",
    "bcmp",
    "memcmp",
    "memcpy",
    "memmove",
    "memset",
    "strlen",
];

/// Whether the host, the ABI or Rust's own code has `name`.
#[must_use]
pub const fn taken(name: &str) -> bool {
    if after(name, "corbits_").is_some() {
        return true;
    }
    let mut at = 0;
    while at < OTHERS.len() {
        if matches!(after(name, OTHERS[at]), Some([])) {
            return true;
        }
        at += 1;
    }
    let mut at = 0;
    while at < MATHS.len() {
        if matches!(after(name, MATHS[at]), Some([] | b"f" | b"f128")) {
            return true;
        }
        at += 1;
    }
    false
}

/// Whether `name` is written `r#name`.
#[must_use]
pub const fn raw(name: &str) -> bool {
    after(name, "r#").is_some()
}

/// What follows `start` in `name`, when it begins so.
const fn after<'a>(name: &'a str, start: &str) -> Option<&'a [u8]> {
    let (mut name, mut start) = (name.as_bytes(), start.as_bytes());
    while let [first, rest @ ..] = start {
        match name {
            [same, left @ ..] if *same == *first => name = left,
            _ => return None,
        }
        start = rest;
    }
    Some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_names_that_are_taken() {
        for name in ["alloc", "trap_message", "corbits_x", "corbits_"] {
            assert!(taken(name), "{name}");
        }
        for name in ["pow", "powf", "powf128", "round", "lgammaf_r", "memcpy"] {
            assert!(taken(name), "{name}");
        }
        for name in ["decide", "rounded", "power", "allocate", "corbits", "lo"] {
            assert!(!taken(name), "{name}");
        }
        assert!(raw("r#match") && !raw("rmatch"));
    }
}
