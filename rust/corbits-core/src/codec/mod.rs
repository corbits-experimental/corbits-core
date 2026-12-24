//! How a value of the remote binding travels as bytes. The model is the
//! JSON data model narrowed: finite doubles, strings of Unicode scalar
//! values, objects with unique keys, nested at most `MAX_DEPTH` deep.
//! Decoding refuses what the model lacks, so no codec carries a value the
//! other cannot.

pub mod cbor;
pub mod json;

use serde_json::{Map, Number, Value};

/// How a call's values travel, as its media type says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Codec {
    /// `application/json`, which every node speaks.
    #[default]
    Json,
    /// `application/cbor`.
    Cbor,
}

impl Codec {
    /// What a `Content-Type` says of the codec.
    pub fn media_type(self) -> &'static str {
        match self {
            Codec::Json => "application/json",
            Codec::Cbor => "application/cbor",
        }
    }

    /// The codec of a `Content-Type`, whatever its parameters and its case,
    /// or `None` for one of neither.
    pub fn of_media_type(content_type: &str) -> Option<Self> {
        let media_type = content_type.split(';').next().unwrap_or_default().trim();
        [Codec::Json, Codec::Cbor]
            .into_iter()
            .find(|codec| codec.media_type().eq_ignore_ascii_case(media_type))
    }

    /// `value` as bytes. `value` is of the model: one nested deeper than
    /// `MAX_DEPTH` is written, but no `decode` takes it back.
    pub fn encode(self, value: &Value) -> Vec<u8> {
        match self {
            Codec::Json => json::encode(value),
            Codec::Cbor => cbor::encode(value),
        }
    }

    /// The value `bytes` say, refused when it is not of the model.
    pub fn decode(self, bytes: &[u8]) -> Result<Value, Fault> {
        match self {
            Codec::Json => json::decode(bytes),
            Codec::Cbor => cbor::decode(bytes),
        }
    }
}

/// Why bytes are no value of the model, displayed as its code.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, thiserror::Error)]
#[non_exhaustive]
pub enum Fault {
    /// The bytes are not of the codec's grammar.
    #[error("malformed")]
    Malformed,
    /// Arrays and objects nest deeper than `MAX_DEPTH`.
    #[error("too-deep")]
    TooDeep,
    /// An object holds a key twice.
    #[error("duplicate-key")]
    DuplicateKey,
    /// The codec has the value and the model does not: a number that is no
    /// finite double, a lone surrogate, a byte string.
    #[error("not-in-model")]
    NotInModel,
}

/// An entry of an object being read, refused if its key was read already.
fn add_entry(map: &mut Map<String, Value>, key: String, value: Value) -> Result<(), Fault> {
    if map.contains_key(&key) {
        return Err(Fault::DuplicateKey);
    }
    map.insert(key, value);
    Ok(())
}

/// A number read from the wire, as the model holds it: finite, and -0 as 0.
fn model_number(number: f64) -> Result<Value, Fault> {
    let number = if number == 0.0 { 0.0 } else { number };
    let mut value = Number::from_f64(number)
        .map(Value::Number)
        .ok_or(Fault::NotInModel)?;
    crate::event::number::read_integers(&mut value);
    Ok(value)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn both_codecs_give_back_what_they_take() {
        let value = json!({
            "\u{1f600}": "é\n\"\u{1}", "a": [1, -1, 0.1, 1e300, null, true], "b": { "c": [] },
        });
        for codec in [Codec::Json, Codec::Cbor] {
            assert_eq!(codec.decode(&codec.encode(&value)), Ok(value.clone()));
        }
    }

    #[test]
    fn json_writes_numbers_as_javascript_does() {
        let value = json!([1.0, 1e20, 9_007_199_254_740_992.0, 1e-6]);
        let text = "[1,100000000000000000000,9007199254740992,0.000001]";
        assert_eq!(Codec::Json.encode(&value), text.as_bytes());
    }

    #[test]
    fn a_surrogate_joins_its_pair_or_is_refused() {
        let decode = |text: &str| Codec::Json.decode(text.as_bytes());
        assert_eq!(decode(r#""a\ud83d\ude00b""#), Ok("a\u{1f600}b".into()));
        for lone in [
            r#""\ud83d""#,
            r#""\ude00""#,
            r#""\ud83dx""#,
            r#""\ud83d\n""#,
            r#""\ud83d\ud83d\ude00""#,
        ] {
            assert_eq!(decode(lone), Err(Fault::NotInModel), "{lone}");
        }
        for malformed in [
            r#""\ud83d"#,
            r#""\ud83d\x""#,
            "\"\\ud83d\n\"",
            r#""\u+123""#,
        ] {
            assert_eq!(decode(malformed), Err(Fault::Malformed), "{malformed}");
        }
    }

    #[test]
    fn a_codec_is_found_by_its_media_type() {
        let of = Codec::of_media_type;
        assert_eq!(of("application/json; charset=utf-8"), Some(Codec::Json));
        assert_eq!(of("Application/CBOR"), Some(Codec::Cbor));
        assert_eq!(of("text/plain"), None);
    }
}
