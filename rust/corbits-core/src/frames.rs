//! The WebSocket transport's frame: a type byte, the call's id, and the
//! type's fields, strings as a length then printable ASCII, the body as the
//! rest of the message.

use std::fmt;

/// The most bytes one data frame carries.
pub const DATA_FRAME_BYTES: usize = 65_536;

/// One message of the transport. Each names the call it is of.
///
/// Its `Debug` shows no token, and a body only by its length.
#[derive(Clone, PartialEq, Eq)]
pub enum Frame {
    /// A client makes a call.
    Call {
        /// The call's id, the client's to choose.
        id: u32,
        /// The operation, such as `lease.acquire`.
        operation: String,
        /// How `body` is written.
        media_type: String,
        /// The caller's bearer token.
        token: String,
        /// The request.
        body: Vec<u8>,
    },
    /// The server answers a call.
    Answer {
        /// The call answered.
        id: u32,
        /// The answer's HTTP status.
        status: u16,
        /// How `body` is written.
        media_type: String,
        /// The answer.
        body: Vec<u8>,
    },
    /// The client waits for the call no longer.
    Cancel {
        /// The call given up.
        id: u32,
    },
    /// Some of the bytes a call or its answer carries.
    Data {
        /// The call the bytes are of.
        id: u32,
        /// At most [`DATA_FRAME_BYTES`]; none ends them.
        bytes: Vec<u8>,
    },
}

impl fmt::Debug for Frame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Frame::Call {
                id,
                operation,
                media_type,
                token: _,
                body,
            } => f
                .debug_struct("Call")
                .field("id", id)
                .field("operation", operation)
                .field("media_type", media_type)
                .field("token", &"<redacted>")
                .field("body_bytes", &body.len())
                .finish(),
            Frame::Answer {
                id,
                status,
                media_type,
                body,
            } => f
                .debug_struct("Answer")
                .field("id", id)
                .field("status", status)
                .field("media_type", media_type)
                .field("body_bytes", &body.len())
                .finish(),
            Frame::Cancel { id } => f.debug_struct("Cancel").field("id", id).finish(),
            Frame::Data { id, bytes } => f
                .debug_struct("Data")
                .field("id", id)
                .field("bytes", &bytes.len())
                .finish(),
        }
    }
}

/// A message that is no frame, or a frame that cannot be written as one.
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
    /// The frame a message holds, or [`Malformed`] for one of no type there
    /// is, one that ends inside a field, a string that is not printable
    /// ASCII, a cancel with a body, or a data frame of more than
    /// [`DATA_FRAME_BYTES`].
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
    /// ASCII or is longer than its length field counts, or when a data frame
    /// carries more than [`DATA_FRAME_BYTES`].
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
            Frame::Data { bytes, .. } if bytes.len() > DATA_FRAME_BYTES => return Err(Malformed),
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
    // The length is the peer's word: room is made for what came, not for it.
    let (mut head, mut rest) = (Vec::new(), Vec::new());
    for chunk in chunks {
        let take = chunk.len().min(length - head.len());
        head.extend(&chunk[..take]);
        rest.extend(&chunk[take..]);
    }
    (head.len() == length).then_some((head, rest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frames_debug_shows_no_token() {
        let call = Frame::Call {
            id: 1,
            operation: "lease.acquire".into(),
            media_type: "application/json".into(),
            token: "secret".into(),
            body: b"the body".to_vec(),
        };
        let shown = format!("{call:?}");
        assert!(shown.contains("lease.acquire"));
        assert!(!shown.contains("secret"), "{shown}");
    }

    #[test]
    fn what_encodes_decodes() {
        let data = |length| Frame::Data {
            id: 1,
            bytes: vec![0; length],
        };
        let largest = data(DATA_FRAME_BYTES);
        assert_eq!(Frame::decode(&largest.encode().unwrap()), Ok(largest));
        assert_eq!(data(DATA_FRAME_BYTES + 1).encode(), Err(Malformed));
    }

    #[test]
    fn a_head_longer_than_the_body_is_none_whatever_it_claims() {
        assert_eq!(head_off([&b"ab"[..]], usize::MAX), None);
        let whole = head_off([&b"ab"[..]], 1);
        assert_eq!(whole, Some((b"a".to_vec(), b"b".to_vec())));
    }
}
