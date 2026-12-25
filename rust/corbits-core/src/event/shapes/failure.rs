//! Why something did not work.

use std::time::Duration;

use serde::{Deserialize, Deserializer, Serialize};

use crate::event::number::JsNumber;
use crate::in_words::words_of;

/// Why something did not work, as the log records it and as every refusal
/// answers.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[non_exhaustive]
pub struct Failure {
    /// What a person reads. No reader branches on it.
    pub message: String,
    /// What a reader branches on. Any string, some of which the format gives a
    /// meaning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// The transition rule a refusal broke (§6), by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Whether what failed may be tried again; unsaid when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    /// The wait asked for before a retry, from 0 to a day.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "retry_after"
    )]
    pub retry_after_ms: Option<JsNumber>,
}

pub(super) fn retry_after<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<JsNumber>, D::Error> {
    let ms = JsNumber::deserialize(deserializer)?;
    if (0.0..=86_400_000.0).contains(&ms.get()) {
        Ok(Some(ms))
    } else {
        Err(serde::de::Error::custom(
            "retryAfterMs must be from 0 to 86400000",
        ))
    }
}

impl Failure {
    /// A failure with a code a reader can branch on.
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            rule: None,
            retryable: None,
            retry_after_ms: None,
        }
    }

    /// The failure of an error: its message, and that of each error that
    /// caused it, joined by `: `.
    pub fn caused_by(code: &str, error: &dyn std::error::Error) -> Self {
        Self::new(code, words_of(error))
    }

    /// The code, or `None` when whoever failed gave none.
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    /// Whether the process died during the call: nobody knows whether it had
    /// its effect.
    pub fn is_interrupted(&self) -> bool {
        self.code() == Some("interrupted")
    }

    /// The failure, saying whether what failed may be tried again.
    #[must_use]
    pub fn with_retryable(self, retryable: bool) -> Self {
        Self {
            retryable: Some(retryable),
            ..self
        }
    }

    /// The failure, saying how long to wait before what failed is tried
    /// again, to the next whole millisecond: a day for any longer wait, which
    /// is the most a failure can ask for. A wait longer than the backoff of
    /// whoever tries again is kept to.
    #[must_use]
    pub fn with_retry_after(self, wait: Duration) -> Self {
        const DAY: u32 = 86_400_000;
        let ms = wait.as_nanos().div_ceil(1_000_000);
        let ms = u32::try_from(ms).map_or(DAY, |ms| ms.min(DAY));
        Self {
            retry_after_ms: Some(ms.into()),
            ..self
        }
    }

    /// The failure, naming the transition rule that was broken.
    #[must_use]
    pub fn with_rule(self, rule: impl Into<String>) -> Self {
        Self {
            rule: Some(rule.into()),
            ..self
        }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.code {
            Some(code) => write!(f, "{code}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

/// In words, as it is displayed, and then what those leave out: `main` shows an
/// `Err` so. The text is for people, and may change in any release.
///
/// ```
/// # use corbits_core::Failure;
/// let declined = Failure::new("card-declined", "no money on it").with_retryable(false);
/// assert_eq!(format!("{declined:?}"), "card-declined: no money on it (retryable: false)");
/// ```
impl std::fmt::Debug for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let no_code = self.code.is_none().then(|| "no code".to_owned());
        let rule = self.rule.as_ref().map(|rule| format!("rule: {rule}"));
        let retryable = self.retryable.map(|may| format!("retryable: {may}"));
        let wait = self.retry_after_ms.map(JsNumber::get);
        let wait = wait.map(|ms| format!("retry after {ms} ms"));
        let more = [no_code, rule, retryable, wait].into_iter().flatten();
        let more: Vec<String> = more.collect();
        write!(f, "{self}")?;
        if more.is_empty() {
            return Ok(());
        }
        write!(f, " ({})", more.join(", "))
    }
}

impl std::error::Error for Failure {}

/// An error that always means the same, so `?` may give it its code. Of any
/// other only who calls knows what it means.
#[doc(hidden)]
// Of a failed `?` the compiler shows the label alone.
#[diagnostic::on_unimplemented(
    label = "say what failed by a code of yours: `.map_err(|why| Failure::caused_by(\"bad-date\", &why))?`"
)]
pub trait Coded: std::error::Error {
    const CODE: &'static str;
}

/// `invalid-json`: text that is no JSON, or JSON of another type.
impl Coded for serde_json::Error {
    const CODE: &'static str = "invalid-json";
}

/// Made by `?` of a `serde_json::Error`, as `invalid-json`, and of a
/// [`PortError`](crate::ports::PortError), as `port-error`. Any other error
/// is given a code by [`Failure::caused_by`].
impl<E: Coded> From<E> for Failure {
    fn from(error: E) -> Self {
        Self::caused_by(E::CODE, &error)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::event::shapes::ToolError;

    #[test]
    fn a_failure_asks_for_whole_milliseconds_and_a_day_at_most() {
        let asked = |wait| {
            let failure = Failure::new("busy", "later").with_retry_after(wait);
            let written = json!(failure);
            let read: Failure = serde_json::from_value(written.clone()).unwrap();
            assert_eq!(read, failure);
            written["retryAfterMs"].as_u64()
        };
        assert_eq!(asked(Duration::ZERO), Some(0));
        assert_eq!(asked(Duration::from_micros(1_001)), Some(2));
        assert_eq!(asked(Duration::from_secs(86_400)), Some(86_400_000));
        assert_eq!(asked(Duration::MAX), Some(86_400_000));
    }

    #[test]
    fn a_tools_error_is_its_failure_told_whole() {
        let busy = Failure::new("busy", "later")
            .with_retryable(true)
            .with_retry_after(Duration::from_secs(2));
        let error = ToolError::from(busy.clone().with_rule("run.done"));
        let written = json!({
            "code": "busy", "message": "later", "retryable": true, "retryAfterMs": 2_000
        });
        assert_eq!(json!(error), written);
        assert_eq!(Failure::from(&error), busy, "but for the rule");

        let unsaid = Failure { code: None, ..busy };
        assert_eq!(ToolError::from(unsaid).code, "tool-error");
    }

    #[test]
    fn a_failure_is_an_error() {
        let failure = Failure::new("not-found", "no tool x").with_retryable(false);
        assert_eq!(failure.retryable, Some(false));
        let error: Box<dyn std::error::Error> = failure.into();
        assert_eq!(error.to_string(), "not-found: no tool x");
    }
}
