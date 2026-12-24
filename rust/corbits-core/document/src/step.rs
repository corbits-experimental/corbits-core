//! A document's steps, as they are read.

use crate::selector::Selector;

/// One step: what it calls, when, and with what.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct Step {
    /// What it calls, and the fields only that kind of step has.
    pub kind: StepKind,
    /// The steps it comes after, in the order of their ids: those written in
    /// its `after` and every one it reads.
    pub after: Vec<String>,
    /// What it reads, the default filled in. Only a `send` and a `receive`
    /// may have none.
    pub input: Option<Selector>,
    /// Whether it runs at all.
    pub when: Option<Selector>,
    /// The step that stands in once it failed for good.
    pub on_failure: Option<String>,
    /// The step that cleans up once it failed for good; the run still fails.
    pub compensate: Option<String>,
    /// How long one attempt may take, in milliseconds. A double, as the
    /// document has it: a failure names it, and it may be past any integer.
    pub timeout_ms: Option<f64>,
    /// How it is tried again.
    pub retry: Option<Retry>,
}

/// How a step is tried again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub struct Retry {
    /// The most attempts, the first among them.
    pub attempts: u64,
    /// The first wait, in milliseconds, doubled for each one after.
    pub backoff_ms: u64,
}

/// What a step calls, by the one key that says so.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum StepKind {
    /// `run`: a run of a director.
    #[non_exhaustive]
    Run {
        /// The director.
        director: Address,
        /// Where it runs.
        placed: Placement,
    },
    /// `tool`: a call of a tool, by its name.
    Tool(String),
    /// `call`: a call of a module's op, `<module>:<op>`.
    Call(String),
    /// `send`: a message.
    #[non_exhaustive]
    Send {
        /// To whom.
        to: String,
        /// Its subject.
        subject: Option<String>,
    },
    /// `receive`: a wait for a module's input, `<module>:<input>`.
    #[non_exhaustive]
    Receive {
        /// The input.
        input: String,
        /// Its `where`: the function that says whether it is this one.
        accepts: Option<String>,
    },
    /// `compute`: a pure function, by its name.
    Compute(String),
    /// `map`: a step for each item of a list.
    #[non_exhaustive]
    Map {
        /// The step.
        step: Box<Step>,
        /// The most at once.
        concurrency: Option<u64>,
        /// How many may fail.
        tolerate: Option<u64>,
    },
    /// `loop`: runs of a director, one after another.
    #[non_exhaustive]
    Loop {
        /// The director.
        director: Address,
        /// Where it runs.
        placed: Placement,
        /// Its `while`: the function that says whether to go on.
        again: String,
        /// The function that makes the next input.
        carry: Option<String>,
        /// The most runs.
        max_iterations: u64,
    },
    /// `wait`: time.
    Wait(Due),
    /// `race`: several steps of which the first to settle wins, by name.
    Race(Vec<(String, Step)>),
}

impl StepKind {
    /// The key that says it: `tool`.
    pub fn name(&self) -> &'static str {
        match self {
            StepKind::Run { .. } => "run",
            StepKind::Tool(_) => "tool",
            StepKind::Call(_) => "call",
            StepKind::Send { .. } => "send",
            StepKind::Receive { .. } => "receive",
            StepKind::Compute(_) => "compute",
            StepKind::Map { .. } => "map",
            StepKind::Loop { .. } => "loop",
            StepKind::Wait(_) => "wait",
            StepKind::Race(_) => "race",
        }
    }
}

/// A name, or a selector that reads one as the step starts.
#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::exhaustive_enums, reason = "there is no third way")]
pub enum Address {
    /// This name.
    Name(String),
    /// Whatever is read.
    Read {
        /// What reads it.
        from: Selector,
        /// The names it may read. Any other is refused; with none given,
        /// access is asked.
        among: Option<Vec<String>>,
    },
}

/// Where a step's run goes.
#[derive(Clone, Debug, Default, PartialEq)]
#[non_exhaustive]
pub struct Placement {
    /// The pool of executors.
    pub pool: Option<Address>,
    /// How long it may wait for one, in milliseconds.
    pub schedule_to_start_ms: Option<u64>,
}

/// When a wait is over.
#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::exhaustive_enums, reason = "there is no third way")]
pub enum Due {
    /// So many milliseconds after it starts.
    ForMs(u64),
    /// At the time read.
    Until(Selector),
}

impl Step {
    pub(crate) fn new(kind: StepKind) -> Self {
        Self {
            kind,
            after: Vec::new(),
            input: None,
            when: None,
            on_failure: None,
            compensate: None,
            timeout_ms: None,
            retry: None,
        }
    }

    /// The step its failure routes to, by either field.
    pub fn route(&self) -> Option<&str> {
        self.on_failure.as_deref().or(self.compensate.as_deref())
    }

    /// The director it runs, and where: of a `run` and a `loop`.
    #[doc(hidden)]
    pub fn child(&self) -> Option<(&Address, &Placement)> {
        match &self.kind {
            StepKind::Run { director, placed }
            | StepKind::Loop {
                director, placed, ..
            } => Some((director, placed)),
            _ => None,
        }
    }

    /// The steps inside it, by what they are: a map's step, a race's racers.
    pub(crate) fn inner(&self) -> Vec<(Option<&str>, &Step)> {
        match &self.kind {
            StepKind::Map { step, .. } => vec![(None, step)],
            StepKind::Race(racers) => racers
                .iter()
                .map(|(name, one)| (Some(&**name), one))
                .collect(),
            _ => Vec::new(),
        }
    }

    /// The selectors that what it calls holds, with where they are.
    fn held(&self, at: &str) -> Vec<(String, &Selector)> {
        if let StepKind::Wait(Due::Until(until)) = &self.kind {
            return vec![(format!("{at}/wait/until"), until)];
        }
        let Some((director, placed)) = self.child() else {
            return Vec::new();
        };
        let mut all = Vec::new();
        if let Address::Read { from, .. } = director {
            all.push((format!("{at}/{}/ref", self.kind.name()), from));
        }
        if let Some(Address::Read { from, .. }) = &placed.pool {
            all.push((format!("{at}/pool"), from));
        }
        all
    }

    /// What it reads: its input, its `when`, and what it, its map's step or
    /// its racers hold reads.
    pub fn selectors(&self) -> Vec<&Selector> {
        let all = self.selectors_at("").into_iter();
        all.map(|(_, one)| one).collect()
    }

    /// Each with where it is.
    #[doc(hidden)]
    pub fn selectors_at(&self, at: &str) -> Vec<(String, &Selector)> {
        let input = self.input.iter().map(|one| (format!("{at}/input"), one));
        let when = self.when.iter().map(|one| (format!("{at}/when"), one));
        let mut all: Vec<_> = input.chain(when).chain(self.held(at)).collect();
        for (racer, one) in self.inner() {
            all.extend(one.held(&inner_at(at, racer)));
        }
        all
    }

    /// The steps it reads.
    pub(crate) fn reads(&self) -> Vec<String> {
        let paths = self.selectors().into_iter().flat_map(Selector::paths);
        let step = |path| crate::selector::step_field(path).map(|(id, _)| id);
        paths.filter_map(step).collect()
    }

    /// The steps it only comes after, and reads nothing of.
    #[doc(hidden)]
    pub fn after_only(&self) -> Vec<&str> {
        let read = self.reads();
        let after = self.after.iter().filter(|dep| !read.contains(dep));
        after.map(String::as_str).collect()
    }
}

/// Where a map's step or a race's racer is.
pub(crate) fn inner_at(at: &str, racer: Option<&str>) -> String {
    match racer {
        None => format!("{at}/map"),
        Some(name) => format!("{at}/race/{}", crate::problem::part(name)),
    }
}
