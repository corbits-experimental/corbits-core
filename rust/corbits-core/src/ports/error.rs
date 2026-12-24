//! What a port says when it could not answer.

use std::error::Error;
use std::fmt;

use crate::event::shapes::Coded;
use crate::in_words::in_words;

/// What a port's calls answer: a domain answer as a value, or that there is
/// none.
pub type PortCall<T> = Result<T, PortError>;

/// A port that could not answer: a store unreachable, a server's refusal.
/// Not a domain answer, which every port returns as a value. `?` makes one of
/// an I/O or JSON error.
pub struct PortError {
    kind: PortErrorKind,
    message: String,
    source: Option<Box<dyn Error + Send + Sync>>,
}

/// What kind of failure a [`PortError`] is, for code to branch on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum PortErrorKind {
    /// Anything another try may fix.
    Failed,
    /// The server refuses this caller or this call, which no retry fixes.
    Refused,
    /// The log holds an event of a format this crate does not read.
    UnsupportedFormat,
}

impl PortError {
    /// A failure another try may fix.
    pub fn new(message: impl Into<String>) -> Self {
        Self::of(PortErrorKind::Failed, message)
    }

    /// A failure of this kind.
    pub fn of(kind: PortErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            source: None,
        }
    }

    /// This failure with the error that caused it.
    pub fn with_source(mut self, source: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        self.source = Some(source.into());
        self
    }

    /// What kind of failure it is.
    pub fn kind(&self) -> PortErrorKind {
        self.kind
    }

    /// What went wrong, in words.
    pub fn message(&self) -> &str {
        &self.message
    }
}

/// As the executor records it: `port-error`, and what caused it told in the
/// message, since nobody else will see its source.
impl Coded for PortError {
    const CODE: &'static str = "port-error";
}

impl From<std::io::Error> for PortError {
    fn from(error: std::io::Error) -> Self {
        Self::new(error.to_string()).with_source(error)
    }
}

impl From<serde_json::Error> for PortError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(error.to_string()).with_source(error)
    }
}

impl fmt::Display for PortError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// In words, those of what caused it too, and its kind where another try does
/// not help. The text is for people, and may change in any release.
impl fmt::Debug for PortError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        in_words(f, self)?;
        match self.kind {
            PortErrorKind::Failed => Ok(()),
            kind => write!(f, " ({kind:?})"),
        }
    }
}

impl Error for PortError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        let source = self.source.as_deref()?;
        Some(source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::Failure;

    #[test]
    fn an_error_becomes_a_port_error_that_says_it_once() {
        fn read() -> PortCall<()> {
            Err(std::io::Error::other("the disk is gone"))?;
            Ok(())
        }
        let error = read().unwrap_err();
        assert_eq!(error.kind(), PortErrorKind::Failed);
        assert!(error.source().is_some());
        let recorded = Failure::new("port-error", "the disk is gone");
        assert_eq!(Failure::from(error), recorded);

        let json = serde_json::from_str::<u8>("{").unwrap_err();
        let said = json.to_string();
        assert_eq!(PortError::from(json).message(), said);
    }
}
