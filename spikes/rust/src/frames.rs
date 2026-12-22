//! The WebSocket transport's frame: a type byte, the call's id, and the
//! type's fields, strings as a length then printable ASCII, the body as the
//! rest of the message.

/// The most bytes one data frame carries.
pub const DATA_FRAME_BYTES: usize = 65_536;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame {
    Call {
        id: u32,
        operation: String,
        media_type: String,
        token: String,
        body: Vec<u8>,
    },
    Answer {
        id: u32,
        status: u16,
        media_type: String,
        body: Vec<u8>,
    },
    Cancel {
        id: u32,
    },
    Data {
        id: u32,
        bytes: Vec<u8>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("not a frame of the WebSocket transport")]
pub struct Malformed;

fn is_printable(text: &[u8]) -> bool {
    text.iter().all(|byte| (0x20..=0x7e).contains(byte))
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Malformed> {
        let (taken, rest) = self.0.split_at_checked(n).ok_or(Malformed)?;
        self.0 = rest;
        Ok(taken)
    }

    fn number(&mut self, width: usize) -> Result<u32, Malformed> {
        let bytes = self.take(width)?;
        Ok(bytes.iter().fold(0, |n, byte| n << 8 | u32::from(*byte)))
    }

    fn text(&mut self, width: usize) -> Result<String, Malformed> {
        let length = self.number(width)?;
        let text = self.take(usize::try_from(length).map_err(|_| Malformed)?)?;
        if is_printable(text) {
            Ok(String::from_utf8_lossy(text).into_owned())
        } else {
            Err(Malformed)
        }
    }

    fn rest(self) -> Vec<u8> {
        self.0.to_vec()
    }
}

impl Frame {
    pub fn decode(bytes: &[u8]) -> Result<Self, Malformed> {
        let mut reader = Reader(bytes);
        let kind = reader.number(1)?;
        let id = reader.number(4)?;
        match kind {
            1 => Ok(Frame::Call {
                id,
                operation: reader.text(1)?,
                media_type: reader.text(1)?,
                token: reader.text(2)?,
                body: reader.rest(),
            }),
            2 => Ok(Frame::Answer {
                id,
                status: u16::try_from(reader.number(2)?).map_err(|_| Malformed)?,
                media_type: reader.text(1)?,
                body: reader.rest(),
            }),
            3 if reader.0.is_empty() => Ok(Frame::Cancel { id }),
            4 if reader.0.len() <= DATA_FRAME_BYTES => Ok(Frame::Data {
                id,
                bytes: reader.rest(),
            }),
            _ => Err(Malformed),
        }
    }

    /// The frame as bytes, refused when a string of it is not printable
    /// ASCII or is longer than its length field counts.
    pub fn encode(&self) -> Result<Vec<u8>, Malformed> {
        let mut out = Vec::new();
        let mut head = |kind: u8, id: u32| {
            out.push(kind);
            out.extend(id.to_be_bytes());
        };
        match self {
            Frame::Call {
                id,
                operation,
                media_type,
                token,
                body,
            } => {
                head(1, *id);
                counted(&mut out, operation)?;
                counted(&mut out, media_type)?;
                let length = u16::try_from(token.len()).map_err(|_| Malformed)?;
                out.extend(length.to_be_bytes());
                text(&mut out, token)?;
                out.extend(body);
            }
            Frame::Answer {
                id,
                status,
                media_type,
                body,
            } => {
                head(2, *id);
                out.extend(status.to_be_bytes());
                counted(&mut out, media_type)?;
                out.extend(body);
            }
            Frame::Cancel { id } => head(3, *id),
            Frame::Data { id, bytes } => {
                head(4, *id);
                out.extend(bytes);
            }
        }
        Ok(out)
    }
}

fn text(out: &mut Vec<u8>, text: &str) -> Result<(), Malformed> {
    if !is_printable(text.as_bytes()) {
        return Err(Malformed);
    }
    out.extend(text.as_bytes());
    Ok(())
}

fn counted(out: &mut Vec<u8>, value: &str) -> Result<(), Malformed> {
    out.push(u8::try_from(value.len()).map_err(|_| Malformed)?);
    text(out, value)
}

/// `corbits-head-length`: on HTTP a bytes call's head and bytes ride one
/// body, and this header says how many of its first bytes are the head.
pub const HEAD_LENGTH: &str = "corbits-head-length";

/// Reads a head of `length` bytes off a body that arrives in chunks: the
/// head, then what of the chunks is left as it came. `None` for a body that
/// ends inside its head.
pub fn head_off<'a>(
    chunks: impl IntoIterator<Item = &'a [u8]>,
    length: usize,
) -> Option<(Vec<u8>, Vec<u8>)> {
    let (mut head, mut rest) = (Vec::with_capacity(length), Vec::new());
    for chunk in chunks {
        let take = chunk.len().min(length - head.len());
        head.extend(&chunk[..take]);
        rest.extend(&chunk[take..]);
    }
    (head.len() == length).then_some((head, rest))
}
