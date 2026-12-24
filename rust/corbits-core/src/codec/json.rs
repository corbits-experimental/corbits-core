//! `application/json`, which every node speaks. Decoding is its own reader:
//! `serde_json` keeps the last of two equal keys and says no more of a
//! fault than its text.

use serde_json::{Map, Value};

use super::{add_entry, model_number, Fault};
use crate::event::MAX_DEPTH;

/// `value` as `JSON.stringify` writes it, in UTF-8, every number as the
/// nearest double. One nested deeper than `MAX_DEPTH` is written, but
/// `decode` does not take it back.
pub fn encode(value: &Value) -> Vec<u8> {
    crate::json::stringify(value).into_bytes()
}

/// The value of the JSON text `bytes`, or why it is none of the model:
/// anything but white space after it is [`Fault::Malformed`].
pub fn decode(bytes: &[u8]) -> Result<Value, Fault> {
    let text = std::str::from_utf8(bytes).map_err(|_| Fault::Malformed)?;
    let mut reader = Reader { text, at: 0 };
    let value = reader.value(0)?;
    reader.space();
    if reader.at == text.len() {
        Ok(value)
    } else {
        Err(Fault::Malformed)
    }
}

struct Reader<'a> {
    text: &'a str,
    at: usize,
}

impl<'a> Reader<'a> {
    fn rest(&self) -> &'a str {
        &self.text[self.at..]
    }

    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    /// Takes the next character past white space when it is `byte`.
    fn takes(&mut self, byte: u8) -> bool {
        self.space();
        let found = self.peek() == Some(byte);
        self.at += usize::from(found);
        found
    }

    fn expect(&mut self, byte: u8) -> Result<(), Fault> {
        self.takes(byte).then_some(()).ok_or(Fault::Malformed)
    }

    fn value(&mut self, depth: usize) -> Result<Value, Fault> {
        self.space();
        match self.peek() {
            Some(b'{' | b'[') if depth >= MAX_DEPTH => Err(Fault::TooDeep),
            Some(b'{') => self.object(depth + 1),
            Some(b'[') => self.array(depth + 1),
            Some(b'"') => self.string().map(Value::String),
            _ => {
                let words = [
                    ("true", Value::Bool(true)),
                    ("false", Value::Bool(false)),
                    ("null", Value::Null),
                ];
                for (word, value) in words {
                    if self.rest().starts_with(word) {
                        self.at += word.len();
                        return Ok(value);
                    }
                }
                self.number()
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, Fault> {
        self.at += 1;
        let mut items = Vec::new();
        if self.takes(b']') {
            return Ok(items.into());
        }
        loop {
            items.push(self.value(depth)?);
            if self.takes(b']') {
                return Ok(items.into());
            }
            self.expect(b',')?;
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, Fault> {
        self.at += 1;
        let mut map = Map::new();
        if self.takes(b'}') {
            return Ok(map.into());
        }
        loop {
            self.space();
            if self.peek() != Some(b'"') {
                return Err(Fault::Malformed);
            }
            let key = self.string()?;
            self.expect(b':')?;
            let value = self.value(depth)?;
            add_entry(&mut map, key, value)?;
            if self.takes(b'}') {
                return Ok(map.into());
            }
            self.expect(b',')?;
        }
    }

    fn digits(&mut self) -> usize {
        let from = self.at;
        while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
            self.at += 1;
        }
        self.at - from
    }

    /// The longest number at the reader, as JSON spells one: `1.` reads as
    /// `1` and leaves the point to be refused after it.
    fn number(&mut self) -> Result<Value, Fault> {
        let from = self.at;
        self.at += usize::from(self.peek() == Some(b'-'));
        if self.peek() == Some(b'0') {
            self.at += 1;
        } else if self.digits() == 0 {
            return Err(Fault::Malformed);
        }
        let whole = self.at;
        if self.peek() == Some(b'.') {
            self.at += 1;
            if self.digits() == 0 {
                self.at = whole;
            }
        }
        let fraction = self.at;
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            self.at += usize::from(matches!(self.peek(), Some(b'+' | b'-')));
            if self.digits() == 0 {
                self.at = fraction;
            }
        }
        let number = self.text[from..self.at].parse();
        model_number(number.map_err(|_| Fault::Malformed)?)
    }

    /// A string. A lone surrogate is no Unicode scalar value, which is said
    /// at the closing quote: text malformed after it is malformed.
    fn string(&mut self) -> Result<String, Fault> {
        self.at += 1;
        let mut read = String::new();
        let mut is_text = true;
        loop {
            let plain = self.plain();
            read.push_str(plain);
            let byte = self.peek().ok_or(Fault::Malformed)?;
            self.at += 1;
            match byte {
                b'"' => break,
                b'\\' => match self.character()? {
                    Some(char) => read.push(char),
                    None => is_text = false,
                },
                _ => return Err(Fault::Malformed),
            }
        }
        is_text.then_some(read).ok_or(Fault::NotInModel)
    }

    /// The run up to the next quote, escape or control character.
    fn plain(&mut self) -> &'a str {
        let rest = self.rest();
        let is_end = |byte: u8| matches!(byte, b'"' | b'\\' | 0..0x20);
        let end = rest.bytes().position(is_end).unwrap_or(rest.len());
        self.at += end;
        &rest[..end]
    }

    /// The character an escape spells, two escapes for a pair of
    /// surrogates; `None` for a surrogate alone.
    fn character(&mut self) -> Result<Option<char>, Fault> {
        let unit = self.escape()?;
        let after = self.at;
        if (0xd800..0xdc00).contains(&unit) && self.rest().starts_with("\\u") {
            self.at += 1;
            let low = self.escape()?;
            if let Some(Ok(char)) = char::decode_utf16([unit, low]).next() {
                return Ok(Some(char));
            }
            self.at = after;
        }
        Ok(char::from_u32(unit.into()))
    }

    fn escape(&mut self) -> Result<u16, Fault> {
        let byte = self.peek().ok_or(Fault::Malformed)?;
        self.at += 1;
        let plain = match byte {
            b'"' | b'\\' | b'/' => byte,
            b'b' => 0x08,
            b'f' => 0x0c,
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            b'u' => {
                let hex = self.text.get(self.at..self.at + 4);
                let hex = hex.filter(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()));
                self.at += 4;
                return hex
                    .and_then(|hex| u16::from_str_radix(hex, 16).ok())
                    .ok_or(Fault::Malformed);
            }
            _ => return Err(Fault::Malformed),
        };
        Ok(plain.into())
    }
}
