//! A JSON number as JavaScript holds it: one IEEE double, written without a
//! fraction when it has none, so `3.0` reads and writes back as `3`, and
//! refused outside the bounds its schema gives.

use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};

#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub struct JsNumber<const LEAST: i64, const MOST: i64>(f64);

/// The largest integer a double holds exactly, `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

impl<const LEAST: i64, const MOST: i64> Serialize for JsNumber<LEAST, MOST> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let value = self.0;
        if value.fract() == 0.0 && value.abs() <= MAX_SAFE {
            serializer.serialize_i64(value as i64)
        } else {
            serializer.serialize_f64(value)
        }
    }
}

impl<'de, const LEAST: i64, const MOST: i64> Deserialize<'de> for JsNumber<LEAST, MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = f64::deserialize(deserializer)?;
        // `i64::MIN` and `i64::MAX` stand for no bound.
        if LEAST != i64::MIN && value < LEAST as f64 {
            return Err(D::Error::custom(format!("{value} is less than {LEAST}")));
        }
        if MOST != i64::MAX && value > MOST as f64 {
            return Err(D::Error::custom(format!("{value} is more than {MOST}")));
        }
        Ok(Self(value))
    }
}
