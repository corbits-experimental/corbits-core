//! Reads each line of each file as a protocol `Event` with the types typify
//! generated (build.rs) and prints one verdict a line, for
//! scripts/codegen-check.ts:
//!
//! ```text
//! <file>:<line> same       it parsed and wrote back the JSON value it read,
//!                          each number spelled as it was
//! <file>:<line> equal      it wrote back the same value, a number spelled
//!                          otherwise (`1` for `1.0`)
//! <file>:<line> changed    it parsed and wrote back another value
//! <file>:<line> refused    it did not parse
//! ```
//!
//! With `--given` first, each line is a parse vector and the event read is
//! its `given`, as written. Each verdict is followed by a tab and the
//! detail. A protocol writer spells an integral number `3`, never `3.0`
//!, so a golden log's events must be `same`.

#[allow(clippy::all, dead_code, unused)]
mod protocol {
    include!(concat!(env!("OUT_DIR"), "/protocol.rs"));
}
mod number;

fn verdict(line: &str) -> String {
    let event: protocol::Event = match serde_json::from_str(line) {
        Ok(event) => event,
        Err(error) => return format!("refused\t{error}"),
    };
    let read: serde_json::Value = serde_json::from_str(line).expect("a JSON line");
    match serde_json::to_value(&event) {
        Ok(written) if written == read => "same\t".to_string(),
        Ok(written) if numbers(written.clone()) == numbers(read) => format!("equal\t{written}"),
        Ok(written) => format!("changed\t{written}"),
        Err(error) => format!("refused\twriting back: {error}"),
    }
}

// A value with each number a double, so `1` and `1.0` are one.
fn numbers(value: serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match value {
        Value::Number(n) => serde_json::json!(n.as_f64()),
        Value::Array(items) => Value::Array(items.into_iter().map(numbers).collect()),
        Value::Object(map) => {
            Value::Object(map.into_iter().map(|(k, v)| (k, numbers(v))).collect())
        }
        other => other,
    }
}

// A parse vector, its `given` kept as written, so `1.0` stays `1.0`.
#[derive(serde::Deserialize)]
struct Vector<'a> {
    #[serde(borrow)]
    given: &'a serde_json::value::RawValue,
}

fn main() {
    let mut args = std::env::args().skip(1).peekable();
    let vectors = args.next_if_eq("--given").is_some();
    for path in args {
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        for (i, line) in text.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let event = if vectors {
                let vector: Vector = serde_json::from_str(line).expect("a parse vector");
                vector.given.get()
            } else {
                line
            };
            println!("{path}:{} {}", i + 1, verdict(event));
        }
    }
}
