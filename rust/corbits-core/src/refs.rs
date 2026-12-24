//! Refs (§3.7): a value outside the event that names it, inline as
//! `text:<string>` for prose and `json:<JSON>` for anything structured.

use serde_json::Value;

use crate::event::number::{read_integers, write_doubles};
use crate::event::shapes::Ref;
use crate::json::stringify;

/// Why a ref names no value this reader reads.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum RefError {
    /// The scheme is neither `text:` nor `json:`, the two there are.
    #[error("not a text: or json: ref")]
    UnknownScheme,
    /// The text after `json:` is not JSON, or nests deeper than the 128
    /// levels this reader follows.
    #[error("not the JSON it says it is: {0}")]
    Json(#[from] serde_json::Error),
}

/// A `json:` ref to `value`, its numbers written as JavaScript writes them.
/// [`Ref::text`] makes one to prose.
pub fn json_ref(value: &Value) -> Ref {
    let mut value = value.clone();
    as_doubles(&mut value);
    Ref {
        reference: format!("json:{}", stringify(&value)),
    }
}

/// Makes every number the double it is in JavaScript, a whole one spelled as
/// an integer.
fn as_doubles(value: &mut Value) {
    read_integers(value);
    write_doubles(value);
}

/// The value `reference` holds, its numbers read as JavaScript reads them:
/// `3.0` is `3`, and an integer past 2^53 the nearest double.
///
/// # Errors
///
/// For a scheme other than `text:` and `json:`, and for JSON that does not
/// parse.
pub fn read_ref(reference: &str) -> Result<Value, RefError> {
    match reference.split_once(':') {
        Some(("text", text)) => Ok(text.into()),
        Some(("json", json)) => {
            let mut value = serde_json::from_str(json)?;
            as_doubles(&mut value);
            Ok(value)
        }
        _ => Err(RefError::UnknownScheme),
    }
}

/// `refValue`: the value a ref names, and the ref itself for one that does
/// not read, so nothing is lost.
pub fn ref_value(reference: &Ref) -> Value {
    read_ref(&reference.reference).unwrap_or_else(|_| reference.reference.clone().into())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn writes_a_whole_number_without_a_fraction() {
        assert_eq!(json_ref(&json!({ "b": 1.0 })).reference, r#"json:{"b":1}"#);
        assert_eq!(json_ref(&json!(0.5)).reference, "json:0.5");
    }

    #[test]
    fn says_why_a_ref_does_not_read() {
        assert!(matches!(read_ref("blob:x"), Err(RefError::UnknownScheme)));
        assert!(matches!(read_ref("text"), Err(RefError::UnknownScheme)));
        let deep = format!("json:{}1{}", "[".repeat(200), "]".repeat(200));
        assert!(matches!(read_ref(&deep), Err(RefError::Json(_))));
    }

    #[test]
    fn reads_numbers_as_the_doubles_they_are() {
        let read = read_ref(r#"json:{"n":3.0,"past":9007199254740993}"#).unwrap();
        assert_eq!(read, json!({ "n": 3, "past": 9_007_199_254_740_992_u64 }));
        assert_eq!(read["n"].as_u64(), Some(3));
    }
}
