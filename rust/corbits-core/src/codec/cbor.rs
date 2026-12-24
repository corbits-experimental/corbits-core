//! `application/cbor` (RFC 8949). One encoding is written: definite
//! lengths, a safe integer in its shortest head, any other number a
//! float64, keys in JCS order. Decoding takes every form of the model's
//! values, and refuses byte strings, tags, undefined and an integer no
//! double holds exactly.

use serde_json::{Map, Value};

use super::{add_entry, model_number, Fault};
use crate::event::number::safe_integer;
use crate::event::MAX_DEPTH;
use crate::json::sorted_keys;

const BREAK: u8 = 0xff;

/// `value` as CBOR, every number as the nearest double. One nested deeper
/// than `MAX_DEPTH` is written, but `decode` does not take it back.
pub fn encode(value: &Value) -> Vec<u8> {
    let mut out = Vec::new();
    write(&mut out, value);
    out
}

#[allow(
    clippy::cast_possible_truncation,
    reason = "each arm bounds what it writes"
)]
fn head(out: &mut Vec<u8>, major: u8, n: u64) {
    let kind = major << 5;
    match n {
        0..24 => out.push(kind | n as u8),
        24..0x100 => out.extend([kind | 24, n as u8]),
        0x100..0x1_0000 => {
            out.push(kind | 25);
            out.extend((n as u16).to_be_bytes());
        }
        0x1_0000..0x1_0000_0000 => {
            out.push(kind | 26);
            out.extend((n as u32).to_be_bytes());
        }
        _ => {
            out.push(kind | 27);
            out.extend(n.to_be_bytes());
        }
    }
}

fn write(out: &mut Vec<u8>, value: &Value) {
    match value {
        Value::Null => out.push(0xf6),
        Value::Bool(false) => out.push(0xf4),
        Value::Bool(true) => out.push(0xf5),
        Value::Number(number) => {
            let double = number.as_f64().unwrap_or_default();
            match safe_integer(double) {
                Some(n) if n >= 0 => head(out, 0, n.unsigned_abs()),
                Some(n) => head(out, 1, n.unsigned_abs() - 1),
                None => {
                    out.push(0xfb);
                    out.extend(double.to_be_bytes());
                }
            }
        }
        Value::String(text) => write_text(out, text),
        Value::Array(items) => {
            head(out, 4, items.len() as u64);
            for item in items {
                write(out, item);
            }
        }
        Value::Object(map) => {
            head(out, 5, map.len() as u64);
            for key in sorted_keys(map) {
                write_text(out, key);
                write(out, &map[key]);
            }
        }
    }
}

fn write_text(out: &mut Vec<u8>, text: &str) {
    head(out, 3, text.len() as u64);
    out.extend(text.as_bytes());
}

/// The value of the one CBOR item `bytes`, or why it is none of the model:
/// anything after the item is [`Fault::Malformed`].
pub fn decode(bytes: &[u8]) -> Result<Value, Fault> {
    let mut reader = Reader { bytes };
    let value = reader.value(0)?;
    if reader.bytes.is_empty() {
        Ok(value)
    } else {
        Err(Fault::Malformed)
    }
}

/// Reads off the front of what is left.
struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Fault> {
        let (taken, rest) = self.bytes.split_at_checked(n).ok_or(Fault::Malformed)?;
        self.bytes = rest;
        Ok(taken)
    }

    fn uint(&mut self, width: usize) -> Result<u64, Fault> {
        let bytes = self.take(width)?;
        Ok(bytes.iter().fold(0, |n, byte| n << 8 | u64::from(*byte)))
    }

    /// The head's argument; `None` for an indefinite length.
    fn argument(&mut self, info: u8) -> Result<Option<u64>, Fault> {
        match info {
            0..24 => Ok(Some(info.into())),
            24..=27 => self.uint(1 << (info - 24)).map(Some),
            31 => Ok(None),
            _ => Err(Fault::Malformed),
        }
    }

    /// A length no longer than the bytes left, so a huge one is refused
    /// before anything is allocated for it.
    fn length(&mut self, info: u8) -> Result<Option<usize>, Fault> {
        let Some(n) = self.argument(info)? else {
            return Ok(None);
        };
        usize::try_from(n)
            .ok()
            .filter(|n| *n <= self.bytes.len())
            .map(Some)
            .ok_or(Fault::Malformed)
    }

    fn value(&mut self, depth: usize) -> Result<Value, Fault> {
        let initial = self.take(1)?[0];
        let info = initial & 0x1f;
        match initial >> 5 {
            major @ (0 | 1) => integer(major == 1, self.argument(info)?.ok_or(Fault::Malformed)?),
            3 => self.text(info).map(Value::String),
            4 | 5 if depth >= MAX_DEPTH => Err(Fault::TooDeep),
            4 => self.array(info, depth + 1),
            5 => self.object(info, depth + 1),
            7 => self.simple(info),
            _ => Err(Fault::NotInModel),
        }
    }

    fn text(&mut self, info: u8) -> Result<String, Fault> {
        if let Some(n) = self.length(info)? {
            let text = std::str::from_utf8(self.take(n)?);
            return text.map(str::to_string).map_err(|_| Fault::Malformed);
        }
        let mut joined = String::new();
        loop {
            match self.take(1)?[0] {
                BREAK => return Ok(joined),
                chunk if chunk >> 5 == 3 && chunk & 0x1f != 31 => {
                    joined.push_str(&self.text(chunk & 0x1f)?);
                }
                _ => return Err(Fault::Malformed),
            }
        }
    }

    /// Whether an item follows, of `left` when the length is definite.
    fn more(&mut self, left: &mut Option<usize>) -> bool {
        match left {
            Some(0) => false,
            Some(n) => {
                *n -= 1;
                true
            }
            None if self.bytes.first() == Some(&BREAK) => {
                self.bytes = &self.bytes[1..];
                false
            }
            None => true,
        }
    }

    fn array(&mut self, info: u8, depth: usize) -> Result<Value, Fault> {
        let mut left = self.length(info)?;
        let mut items = Vec::new();
        while self.more(&mut left) {
            items.push(self.value(depth)?);
        }
        Ok(items.into())
    }

    fn object(&mut self, info: u8, depth: usize) -> Result<Value, Fault> {
        let mut left = self.length(info)?;
        let mut map = Map::new();
        while self.more(&mut left) {
            let Value::String(key) = self.value(depth)? else {
                return Err(Fault::NotInModel);
            };
            let value = self.value(depth)?;
            add_entry(&mut map, key, value)?;
        }
        Ok(map.into())
    }

    fn simple(&mut self, info: u8) -> Result<Value, Fault> {
        #[allow(clippy::cast_possible_truncation, reason = "as wide as was read")]
        let number = match info {
            20 => return Ok(false.into()),
            21 => return Ok(true.into()),
            22 => return Ok(Value::Null),
            25 => half(self.uint(2)? as u16),
            26 => f32::from_bits(self.uint(4)? as u32).into(),
            27 => f64::from_bits(self.uint(8)?),
            31 => return Err(Fault::Malformed),
            _ => return Err(Fault::NotInModel),
        };
        model_number(number)
    }
}

/// RFC 8949 Appendix D: a half-precision float as a double.
fn half(bits: u16) -> f64 {
    let sign = if bits & 0x8000 == 0 { 1.0 } else { -1.0 };
    let exponent = i32::from(bits >> 10 & 0x1f);
    let fraction = f64::from(bits & 0x3ff);
    sign * match exponent {
        0 => fraction * 2_f64.powi(-24),
        31 if fraction == 0.0 => f64::INFINITY,
        31 => f64::NAN,
        _ => (fraction + 1024.0) * 2_f64.powi(exponent - 25),
    }
}

/// A wire integer, refused when no double holds it exactly.
fn integer(negative: bool, n: u64) -> Result<Value, Fault> {
    let exact = i128::from(n);
    let exact = if negative { -1 - exact } else { exact };
    #[allow(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        reason = "compared with the integer it came from"
    )]
    let double = exact as f64;
    #[allow(clippy::cast_possible_truncation, reason = "the double is integral")]
    if double as i128 != exact {
        return Err(Fault::NotInModel);
    }
    model_number(double)
}
