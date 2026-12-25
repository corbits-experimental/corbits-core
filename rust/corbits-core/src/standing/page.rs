//! A run's standing as a person reads it, a line for the run and one for each
//! thing it waits for; and a report of a run with what a person needs beside it.

use std::fmt;
use std::time::Duration;

use super::{ms, not_undone, FailedAt, NotUndone, Standing, Waiting, WaitsFor};
use crate::event::{Failure, IsoTime};
use crate::parked_words;
use crate::report::{run_report, RunReport};
use crate::state::RunState;
use crate::workflow::{self, Phase};

impl fmt::Display for WaitsFor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tool(name) => write!(f, "tool {name}"),
            Self::Model => f.write_str("the model"),
            Self::Op(name) => f.write_str(name),
            Self::Child(run_id) => write!(f, "run {run_id}"),
            Self::Person(_) => f.write_str("a person"),
            Self::Message => f.write_str("a message"),
            Self::Signal(name) => write!(f, "signal {name}"),
            Self::Until(at) => write!(f, "{}", at.as_str()),
            Self::Other => f.write_str("another step"),
        }
    }
}

impl FailedAt {
    /// The failure alone, with nothing of what is left.
    fn alone(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.step {
            Some(step) => write!(f, "failed at step {step}: {}", self.error),
            None => write!(f, "failed: {}", self.error),
        }
    }
}

impl fmt::Display for FailedAt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.alone(f)?;
        match &*self.not_undone {
            [] => Ok(()),
            left => write!(f, "; not undone: {}", listed(left)),
        }
    }
}

impl fmt::Display for NotUndone {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.step)?;
        match &self.why {
            Some(why) => write!(f, " ({why})"),
            None => Ok(()),
        }
    }
}

pub(super) fn listed(left: &[NotUndone]) -> String {
    let left: Vec<String> = left.iter().map(ToString::to_string).collect();
    left.join(", ")
}

impl std::error::Error for FailedAt {}

/// `3 d 4 h`, `4 h 5 min`, `12 s`.
struct Lasted(Duration);

impl fmt::Display for Lasted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let s = self.0.as_secs();
        let (more, less) = match s {
            0..60 => return write!(f, "{s} s"),
            60..3_600 => ((s / 60, "min"), (s % 60, "s")),
            3_600..86_400 => ((s / 3_600, "h"), (s % 3_600 / 60, "min")),
            _ => ((s / 86_400, "d"), (s % 86_400 / 3_600, "h")),
        };
        write!(f, "{} {}", more.0, more.1)?;
        match less {
            (0, _) => Ok(()),
            (less, unit) => write!(f, " {less} {unit}"),
        }
    }
}

fn between(from: &IsoTime, to: &IsoTime) -> Lasted {
    let lasted = u64::try_from(ms(to).saturating_sub(ms(from))).unwrap_or(0);
    Lasted(Duration::from_millis(lasted))
}

impl Standing {
    /// How the run stands, and since when.
    fn write_phase(&self, f: &mut fmt::Formatter<'_>, parked_at: Option<&Waiting>) -> fmt::Result {
        let since_start = between(&self.started, &self.read_at);
        match self.phase {
            None => {
                let waited = self.unheld_for.map_or(since_start, Lasted);
                write!(f, "not taken: no worker has had it for {waited}")
            }
            Some(Phase::Ended) => {
                let lasted = between(&self.started, &self.last_event);
                write!(f, "{} after {lasted}", self.status.as_str())
            }
            Some(Phase::Parked) => {
                let since = parked_at.map_or(&self.last_event, |at| &at.since);
                write!(f, "parked for {}", between(since, &self.read_at))
            }
            Some(Phase::Undoing) => write!(f, "undoing, begun {since_start} ago"),
            Some(Phase::Running) => write!(f, "running for {since_start}"),
        }
    }

    /// Who has the run, or what waits for someone to.
    fn write_holder(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if !self.unheard.is_empty() {
            let (what, wait) = (unheard(&self.unheard), self.unheld_for);
            write!(f, "\n  {what} for a worker")?;
            // Of one never taken, the first line says since when.
            return match wait.filter(|_| self.phase.is_some()) {
                Some(waited) => write!(f, ", {}", Lasted(waited)),
                None => Ok(()),
            };
        }
        match (&self.holder, self.unheld_for) {
            (Some(holder), _) => write!(f, "\n  held by {}", holder.executor_id),
            (None, Some(waited)) if self.phase.is_some() => {
                write!(f, "\n  held by nobody, with work for {}", Lasted(waited))
            }
            _ => Ok(()),
        }
    }
}

impl Waiting {
    /// One wait, as a line under its run.
    fn write_line(&self, f: &mut fmt::Formatter<'_>, read_at: &IsoTime) -> fmt::Result {
        f.write_str("\n  waits")?;
        let place = self.place();
        if !place.is_empty() {
            write!(f, " at {place}")?;
        }
        if self.attempt > 1 {
            write!(f, ", attempt {},", self.attempt)?;
        } else if !place.is_empty() {
            f.write_str(",")?;
        }
        let lasted = between(&self.since, read_at);
        write!(f, " for {}, {lasted}", self.what())?;
        match &self.last_error {
            Some(why) => write!(f, "; before: {why}"),
            None => Ok(()),
        }
    }
}

impl fmt::Display for Standing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}  {}  ", self.run_id, self.director)?;
        let parked_at = self.parked_at();
        self.write_phase(f, parked_at)?;
        if let Some(misfit) = &self.parked {
            let at = parked_at.map_or("a gate", |at| &at.step);
            write!(f, "\n  parked at {at}: {misfit}")?;
        }
        if let Some(failed) = &self.failed_at {
            f.write_str("\n  ")?;
            failed.alone(f)?;
        }
        for waiting in &self.waiting {
            if parked_at == Some(waiting) {
                continue;
            }
            waiting.write_line(f, &self.read_at)?;
        }
        if self.phase == Some(Phase::Ended) && !self.owed.is_empty() {
            let failed = self.failed_at.as_ref();
            let left = failed.map(|failed| listed(&failed.not_undone));
            let left = left.unwrap_or_else(|| self.owed.join(", "));
            write!(f, "\n  not undone: {left}")?;
        }
        self.write_holder(f)
    }
}

/// `a message and an answer wait`, each kind once.
fn unheard(kinds: &[String]) -> String {
    let mut said: Vec<&str> = Vec::new();
    for kind in kinds {
        let word = match &**kind {
            "input.message" => "a message",
            "input.answer" => "an answer",
            "input.signal" => "a signal",
            "input.cancel" => "a cancel",
            "input.childEnded" => "the end of a run it started",
            "input.durable:stop" => "a stop",
            other => other,
        };
        if !said.contains(&word) {
            said.push(word);
        }
    }
    let waits = if said.len() == 1 { "waits" } else { "wait" };
    match said.pop() {
        Some(last) if said.is_empty() => format!("{last} {waits}"),
        Some(last) => format!("{} and {last} {waits}", said.join(", ")),
        None => String::new(),
    }
}

/// [`run_report`] for a person: the gate a run is parked at says how to free it,
/// which the log has no words for, and a run that left something not undone
/// why that was.
pub(crate) fn run_report_in_words(state: &RunState, tree: &[&RunState], queued: bool) -> RunReport {
    let mut report = run_report(state, tree, queued);
    for open in &mut report.gates {
        let gate = &mut open.gate.gate;
        if gate.reason.is_none() {
            gate.reason = parked_words::why(gate).map(|why| why.message);
        }
    }
    if let Some(error) = &mut report.error {
        say_why_not_undone(state, error);
    }
    report
}

/// The error of a run that ended with undos not made names their steps. Here it
/// says of each why, which the log has at the undo.
fn say_why_not_undone(state: &RunState, error: &mut Failure) {
    if error.code() != Some(workflow::NOT_UNDONE) {
        return;
    }
    let Some((why, steps)) = error.message.rsplit_once("; not undone: ") else {
        return;
    };
    let steps: Vec<String> = steps.split(", ").map(Into::into).collect();
    let left = listed(&not_undone(state, &steps));
    error.message = format!("{why}; not undone: {left}");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{Failure, Id};
    use crate::ports::Holder;
    use crate::state::RunStatus;

    #[test]
    fn how_long_it_lasted_is_said_in_two_units_at_most() {
        let said = |s| Lasted(Duration::from_secs(s)).to_string();
        let lasted = [0, 59, 60, 61, 14_700, 7_200, 86_400, 273_600].map(said);
        let is = [
            "0 s",
            "59 s",
            "1 min",
            "1 min 1 s",
            "4 h 5 min",
            "2 h",
            "1 d",
            "3 d 4 h",
        ];
        assert_eq!(lasted, is);
    }

    #[test]
    fn a_standing_is_a_page_for_a_person() {
        let at = |time: &str| IsoTime::new(format!("2026-03-02T{time}Z")).unwrap();
        let mut standing = Standing {
            run_id: Id::new("b-1").unwrap(),
            director: "travel/trip".into(),
            hash: Some("1".into()),
            status: RunStatus::Running,
            phase: Some(Phase::Running),
            waiting: vec![Waiting {
                step: "charge".into(),
                on: WaitsFor::Tool("charge".into()),
                since: at("13:04:48"),
                attempt: 2,
                last_error: Some(Failure::new("card-busy", "try later")),
                tool: None,
            }],
            failed_at: None,
            parked: None,
            owed: vec!["book".into()],
            started: at("09:00:00"),
            last_event: at("13:04:59"),
            read_at: at("13:05:00"),
            holder: Some(Holder {
                executor_id: crate::Name::new("worker-7").unwrap(),
                lease: 1,
                expires_at: at("13:05:30"),
            }),
            unheld_for: None,
            unheard: Vec::new(),
        };
        let said = "b-1  travel/trip  running for 4 h 5 min\n  \
             waits at charge, attempt 2, for tool charge, 12 s; before: card-busy: try later\n  \
             held by worker-7";
        assert_eq!(standing.to_string(), said);

        // Its worker is gone, and it is undoing.
        standing.phase = Some(Phase::Undoing);
        (standing.holder, standing.unheld_for) = (None, Some(Duration::from_secs(61)));
        standing.waiting.clear();
        standing.failed_at = Some(FailedAt {
            step: Some("charge".into()),
            error: Failure::new("card-declined", "no"),
            not_undone: Vec::new(),
        });
        let said = "b-1  travel/trip  undoing, begun 4 h 5 min ago\n  \
             failed at step charge: card-declined: no\n  \
             held by nobody, with work for 1 min 1 s";
        assert_eq!(standing.to_string(), said);

        standing.phase = Some(Phase::Ended);
        standing.status = RunStatus::Cancelled;
        (standing.failed_at, standing.unheld_for) = (None, None);
        let said = "b-1  travel/trip  cancelled after 4 h 4 min\n  not undone: book";
        assert_eq!(standing.to_string(), said);
    }
}
