//! What is wrong with a document, and where.

use std::fmt;

use serde::Serialize;

/// One thing wrong with a document, or worth a look.
///
/// | code | what it says |
/// | --- | --- |
/// | `not-a-workflow` | it is no JSON, no object, or has no steps |
/// | `id`, `kind`, `field`, `names`, `path`, `input` | a part of it is not of its form, or names or reads what is not there |
/// | `handlers`, `placement`, `racers`, `winner`, `error-read`, `address`, `tool` | what a step says does not go together |
/// | `cycle`, `never-runs`, `output-absent` | no run of it could end well |
/// | `unheld`, `modules` | the program does not have what it names |
/// | `shape` | it reads of a value what is not in it: a refusal for a module's value, a note for a function's |
/// | `input-shape` | a note: a step hands over what does not fit |
/// | `skipped-with`, `output-skipped` | a [hint](Self::is_hint) |
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[non_exhaustive]
pub struct Problem {
    /// Which rule it breaks, as every SDK names it: `cycle`, `never-runs`.
    pub code: &'static str,
    /// Where it is, as a JSON Pointer: `/steps/charge/after/0`.
    pub at: String,
    /// The line of the text it was read from, from 1. None of a value that
    /// had no text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    /// The column, from 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<usize>,
    /// What it is and what to change: `step charge: after names reserv, which
    /// is not a step; did you mean reserve?`.
    pub message: String,
}

impl Problem {
    /// A problem at a JSON Pointer.
    pub fn new(code: &'static str, at: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code,
            at: at.into(),
            line: None,
            column: None,
            message: message.into(),
        }
    }

    /// Whether it may well be meant, and is told for a person to look at: a
    /// step that is skipped with another, an output a skipped step leaves
    /// out. Every other problem is a mistake as far as anyone can tell.
    ///
    /// ```
    /// # use corbits_core_document::{InvalidDocument, WorkflowDocument};
    /// let document: WorkflowDocument = r#"{ "id": "shop/order", "steps": {
    ///     "wrap": { "tool": "wrap", "when": { "from": "input.gift" } },
    ///     "ship": { "tool": "ship", "after": ["wrap"], "input": { "from": "input" } }
    /// } }"#.parse()?;
    /// let notes = document.notes();
    /// assert_eq!(notes[0].code, "skipped-with");
    /// assert!(notes[0].is_hint());
    /// # Ok::<(), InvalidDocument>(())
    /// ```
    pub fn is_hint(&self) -> bool {
        matches!(self.code, "skipped-with" | "output-skipped")
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)?;
        match (self.line, self.column) {
            (Some(line), Some(column)) => write!(f, " (line {line}, column {column})"),
            _ if self.at.is_empty() => Ok(()),
            _ => write!(f, " (at {})", self.at),
        }
    }
}

/// Why a document is no workflow, told before any run: every problem of the
/// first kind there are any of, so a person mends them in one go.
#[derive(Clone, PartialEq, Eq)]
pub struct InvalidDocument {
    id: Option<String>,
    problems: Vec<Problem>,
}

/// In words, as it is displayed: `main` shows an `Err` by its `Debug`.
impl fmt::Debug for InvalidDocument {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl InvalidDocument {
    /// `problems` of the document `id`: one at least.
    #[doc(hidden)]
    pub fn new(id: Option<&str>, problems: Vec<Problem>) -> Self {
        let id = id.map(ToOwned::to_owned);
        Self { id, problems }
    }

    /// The same, each message as `said` has it.
    #[doc(hidden)]
    #[must_use]
    pub fn reworded(mut self, said: impl Fn(&Problem) -> String) -> Self {
        for problem in &mut self.problems {
            problem.message = said(problem);
        }
        self
    }

    /// The code of the first problem.
    pub fn code(&self) -> &'static str {
        self.problems
            .first()
            .map_or("not-a-workflow", |problem| problem.code)
    }

    /// Each problem, with where it is: what an editor underlines.
    pub fn problems(&self) -> &[Problem] {
        &self.problems
    }

    pub(crate) fn located(mut self, text: &str) -> Self {
        for problem in &mut self.problems {
            if let Some((line, column)) = locate(text, &problem.at) {
                (problem.line, problem.column) = (Some(line), Some(column));
            }
        }
        self
    }
}

impl fmt::Display for InvalidDocument {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(id) = &self.id {
            write!(f, "workflow {id}: ")?;
        }
        match &self.problems[..] {
            [one] => one.fmt(f),
            many => {
                write!(f, "{} problems", many.len())?;
                many.iter().try_for_each(|one| write!(f, "\n  {one}"))
            }
        }
    }
}

impl std::error::Error for InvalidDocument {}

/// `key` as one part of a JSON Pointer.
pub fn part(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// Where a step is, as a JSON Pointer.
pub fn at_step(id: &str) -> String {
    format!("/steps/{}", part(id))
}

/// What was meant by `said`, of `known`, when it is but a slip away.
pub(crate) fn meant<'a>(said: &str, known: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    let lower = said.to_lowercase();
    let near = known.into_iter().filter_map(|known| {
        let other = known.to_lowercase();
        let starts = lower.len() > 2 && (other.starts_with(&lower) || lower.starts_with(&other));
        let far = distance(&lower, &other);
        (starts || far <= said.len().min(known.len()) / 3).then_some((far, known))
    });
    near.min_by_key(|(far, _)| *far).map(|(_, known)| known)
}

/// `; did you mean reserve?`, or nothing.
#[doc(hidden)]
pub fn hint<'a>(said: &str, known: impl IntoIterator<Item = &'a str>) -> String {
    meant(said, known)
        .map(|known| format!("; did you mean {known}?"))
        .unwrap_or_default()
}

fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.chars().enumerate() {
        let mut corner = std::mem::replace(&mut row[0], i + 1);
        for (j, y) in b.iter().enumerate() {
            let swap = corner + usize::from(x != *y);
            corner = row[j + 1];
            row[j + 1] = swap.min(corner + 1).min(row[j] + 1);
        }
    }
    row[b.len()]
}

/// The line and column of what `pointer` names in `text`, which is JSON: of a
/// field that holds an object or a list, its key.
fn locate(text: &str, pointer: &str) -> Option<(usize, usize)> {
    let parts = pointer.split('/').skip(1);
    let parts: Vec<String> = parts
        .map(|part| part.replace("~1", "/").replace("~0", "~"))
        .collect();
    let mut scan = Scan { text, at: 0 };
    let at = scan.find(&parts)?;
    let before = &text[..at];
    let line = before.matches('\n').count() + 1;
    let start = before.rfind('\n').map_or(0, |end| end + 1);
    Some((line, before[start..].chars().count() + 1))
}

/// A walk over text known to be JSON.
struct Scan<'a> {
    text: &'a str,
    at: usize,
}

impl Scan<'_> {
    fn next(&mut self) -> Option<u8> {
        let bytes = self.text.as_bytes();
        while bytes
            .get(self.at)
            .is_some_and(|b| b.is_ascii_whitespace() || matches!(b, b',' | b':'))
        {
            self.at += 1;
        }
        bytes.get(self.at).copied()
    }

    fn string(&mut self) -> Option<String> {
        let start = self.at;
        let bytes = self.text.as_bytes();
        self.at += 1;
        while *bytes.get(self.at)? != b'"' {
            self.at += if bytes[self.at] == b'\\' { 2 } else { 1 };
        }
        self.at += 1;
        serde_json::from_str(self.text.get(start..self.at)?).ok()
    }

    fn skip(&mut self) -> Option<()> {
        match self.next()? {
            b'"' => {
                self.string()?;
            }
            b'{' | b'[' => {
                self.at += 1;
                while !matches!(self.next()?, b'}' | b']') {
                    self.skip()?;
                }
                self.at += 1;
            }
            _ => {
                let rest = &self.text.as_bytes()[self.at..];
                let ends = |b: &u8| b.is_ascii_whitespace() || matches!(b, b',' | b'}' | b']');
                self.at += rest.iter().position(ends).unwrap_or(rest.len());
            }
        }
        Some(())
    }

    fn find(&mut self, parts: &[String]) -> Option<usize> {
        let open = self.next()?;
        let Some((part, rest)) = parts.split_first() else {
            return Some(self.at);
        };
        self.at += 1;
        match open {
            b'[' => {
                for _ in 0..part.parse::<usize>().ok()? {
                    self.skip()?;
                }
                self.find(rest)
            }
            b'{' => {
                // The last of a key, as the value read holds.
                let mut found = None;
                while self.next()? != b'}' {
                    let key_at = self.at;
                    if self.string()? == *part {
                        let holds = matches!(self.next()?, b'{' | b'[');
                        let value_at = self.at;
                        found = Some(if rest.is_empty() {
                            [value_at, key_at][usize::from(holds)]
                        } else {
                            self.find(rest).unwrap_or(key_at)
                        });
                        self.at = value_at;
                    }
                    self.skip()?;
                }
                found
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pointer_is_found_in_text() {
        let text = "{\n  \"a\": { \"x\\\"y\": [1, {\"b\": \"}\"}, -2.5e3] },\n  \"c/d\": true\n}";
        assert_eq!(locate(text, "/a"), Some((2, 3)));
        assert_eq!(locate(text, "/a/x\"y/0"), Some((2, 19)));
        assert_eq!(locate(text, "/a/x\"y/2"), Some((2, 34)));
        assert_eq!(locate(text, "/c~1d"), Some((3, 10)));
        assert_eq!(locate(text, "/none"), None);
        assert_eq!(locate(text, ""), Some((1, 1)));
    }

    #[test]
    fn a_slip_is_guessed_and_another_word_is_not() {
        let known = ["reserve", "charge", "timeoutMs"];
        assert_eq!(meant("reserv", known), Some("reserve"));
        assert_eq!(meant("timeout", known), Some("timeoutMs"));
        assert_eq!(meant("ship", known), None);
    }
}
