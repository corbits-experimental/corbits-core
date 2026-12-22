//! Numbers as JavaScript holds them (§2.1): one IEEE double, so `3`, `3.0`
//! and `3e0` are one value, written `3`.

use std::ops::Add;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Number, Value};

/// The largest integer a double holds exactly, `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// A number the format types `number`: written without a fraction when it
/// has none, so a sum of halves writes `1`, not `1.0`.
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub struct JsNumber(f64);

impl JsNumber {
    pub fn get(self) -> f64 {
        self.0
    }
}

impl From<f64> for JsNumber {
    fn from(value: f64) -> Self {
        Self(value)
    }
}

impl From<u32> for JsNumber {
    fn from(value: u32) -> Self {
        Self(value.into())
    }
}

impl Add for JsNumber {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self(self.0 + other.0)
    }
}

impl Serialize for JsNumber {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match safe_integer(self.0) {
            Some(integer) => serializer.serialize_i64(integer),
            None => serializer.serialize_f64(self.0),
        }
    }
}

impl<'de> Deserialize<'de> for JsNumber {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        f64::deserialize(deserializer).map(Self)
    }
}

/// A number at least 0, such as a model's temperature.
pub(crate) fn non_negative<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<JsNumber>, D::Error> {
    let number = f64::deserialize(deserializer)?;
    if number >= 0.0 {
        Ok(Some(JsNumber(number)))
    } else {
        Err(serde::de::Error::custom(format!(
            "must be at least 0, got {number}"
        )))
    }
}

/// A lease (§2.1): an integer of at least 1, and a safe one.
pub(crate) fn lease<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let lease = u64::deserialize(deserializer)?;
    #[allow(clippy::cast_precision_loss, reason = "compared against a safe bound")]
    let safe = lease as f64 <= MAX_SAFE;
    if lease >= 1 && safe {
        Ok(lease)
    } else {
        Err(serde::de::Error::custom(format!(
            "a lease is an integer of at least 1, got {lease}"
        )))
    }
}

/// Reads every number of `value` as JavaScript does: one that is a safe
/// integer, `1.0` and `1e0` among them, as an integer, and one that is not
/// as a double, so the typed reading takes the first wherever the format
/// takes an integer and refuses the second there.
pub(crate) fn read_integers(value: &mut Value) {
    match value {
        Value::Number(number) => {
            let double = number.as_f64().unwrap_or(f64::NAN);
            if let Some(integer) = safe_integer(double) {
                *number = Number::from(integer);
            } else if let Some(double) = Number::from_f64(double) {
                *number = double;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(read_integers),
        Value::Object(map) => map.values_mut().for_each(read_integers),
        _ => {}
    }
}

/// Writes every whole double of `value` past the safe range as an integer,
/// as `JSON.stringify` writes it: `9007199254740992`, not
/// `9007199254740992.0`. One past `u64` is left a double.
pub(crate) fn write_doubles(value: &mut Value) {
    match value {
        Value::Number(number) if number.is_f64() => {
            let double = number.as_f64().unwrap_or(f64::NAN);
            if let Some(integer) = whole(double) {
                *number = integer;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(write_doubles),
        Value::Object(map) => map.values_mut().for_each(write_doubles),
        _ => {}
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "checked whole and in range"
)]
fn whole(value: f64) -> Option<Number> {
    const U64: f64 = 18_446_744_073_709_551_616.0;
    const I64: f64 = -9_223_372_036_854_775_808.0;
    if value.fract() != 0.0 {
        None
    } else if (0.0..U64).contains(&value) {
        Some(Number::from(value as u64))
    } else if (I64..0.0).contains(&value) {
        Some(Number::from(value as i64))
    } else {
        None
    }
}

#[allow(clippy::cast_possible_truncation, reason = "checked whole and safe")]
pub(crate) fn safe_integer(value: f64) -> Option<i64> {
    (value.fract() == 0.0 && value.abs() <= MAX_SAFE).then_some(value as i64)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn writes_integral_values_without_a_fraction() {
        let n: JsNumber = serde_json::from_str("3.0").unwrap();
        assert_eq!(serde_json::to_string(&n).unwrap(), "3");
        let sum = JsNumber::from(0.5) + JsNumber::from(0.25);
        assert_eq!(serde_json::to_string(&sum).unwrap(), "0.75");
    }

    #[test]
    fn reads_an_integer_however_it_is_spelled() {
        let mut value: Value =
            serde_json::from_str(r#"[1.0, 1e0, 1.5, {"a": 2.0}, 9007199254740992]"#).unwrap();
        read_integers(&mut value);
        assert_eq!(
            value,
            json!([1, 1, 1.5, { "a": 2 }, 9_007_199_254_740_992.0])
        );
    }

    #[test]
    fn writes_a_whole_double_past_the_safe_range_as_an_integer() {
        let mut value: Value = serde_json::from_str("[9007199254740993, 0.1, -1e18]").unwrap();
        read_integers(&mut value);
        write_doubles(&mut value);
        assert_eq!(
            value.to_string(),
            "[9007199254740992,0.1,-1000000000000000000]"
        );
    }
}
