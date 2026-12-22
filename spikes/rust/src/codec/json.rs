//! `application/json`, which every node speaks. Decoding is its own reader:
//! `serde_json` keeps the last of two equal keys and says no more of a
//! fault than its text.

use serde_json::{Map, Value};

use super::{add_entry, model_number, Fault};
use crate::event::MAX_DEPTH;

pub fn encode(value: &Value) -> Vec<u8> {
    value.to_string().into_bytes()
}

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

    /// A string, read into UTF-16 so the two escapes of a surrogate pair
    /// join; a lone one is no Unicode scalar value.
    fn string(&mut self) -> Result<String, Fault> {
        self.at += 1;
        let mut units: Vec<u16> = Vec::new();
        loop {
            let char = self.rest().chars().next().ok_or(Fault::Malformed)?;
            self.at += char.len_utf8();
            match char {
                '"' => break,
                '\\' => units.push(self.escape()?),
                '\0'..='\u{1f}' => return Err(Fault::Malformed),
                _ => units.extend(char.encode_utf16(&mut [0; 2]).iter()),
            }
        }
        String::from_utf16(&units).map_err(|_| Fault::NotInModel)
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
