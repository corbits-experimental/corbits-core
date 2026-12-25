//! A document's JSON as steps: each field known, and of its own form.

use serde_json::{Map, Value};

use crate::flow::Flow;
use crate::problem::{at_step, hint, part, Problem};
use crate::selector::Selector;
use crate::step::{inner_at, Address, Due, Placement, Retry, Step, StepKind};

type Kind = (&'static str, &'static [&'static str]);

/// Each kind of step, by the one field that says what it calls, and the
/// fields of its own.
const KINDS: [Kind; 10] = [
    ("run", &["pool", "pools", "scheduleToStartMs", "retry"]),
    ("tool", &["retry"]),
    ("call", &["retry"]),
    ("send", &["subject", "retry"]),
    ("receive", &["where"]),
    ("compute", &[]),
    ("map", &["concurrency", "tolerate"]),
    (
        "loop",
        &[
            "pool",
            "pools",
            "scheduleToStartMs",
            "while",
            "carry",
            "maxIterations",
        ],
    ),
    ("wait", &[]),
    ("race", &[]),
];

const PLACED: [&str; 6] = [
    "after",
    "input",
    "onFailure",
    "compensate",
    "when",
    "timeoutMs",
];

/// A whole number from 0, however it is spelled: `3`, `3.0`, `3e0`.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "whole and in range"
)]
fn whole(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        let whole = value.as_f64().filter(|n| n.fract() == 0.0 && *n >= 0.0);
        whole.map(|n| n as u64)
    })
}

fn got(value: &Value) -> String {
    if value.is_null() {
        return "none".into();
    }
    value.to_string()
}

/// Reads on after a problem, so that all are told at once.
#[derive(Default)]
pub(crate) struct Reader {
    pub problems: Vec<Problem>,
}

/// A step's fields, whose they are and where.
#[derive(Clone, Copy)]
struct Fields<'a> {
    of: &'a str,
    at: &'a str,
    all: &'a Map<String, Value>,
}

impl Reader {
    fn problem(&mut self, code: &'static str, at: impl Into<String>, why: impl Into<String>) {
        self.problems.push(Problem::new(code, at, why));
    }

    pub(crate) fn flow(&mut self, document: &Value) -> Option<Flow> {
        let steps = document
            .as_object()
            .and_then(|d| d.get("steps")?.as_object());
        let (Some(fields), Some(steps)) = (document.as_object(), steps) else {
            let why =
                "a workflow document is an object with steps, `{ \"id\": .., \"steps\": { .. } }`";
            self.problem("not-a-workflow", "", why);
            return None;
        };
        let known = ["id", "steps", "tools", "output"];
        for field in fields
            .keys()
            .filter(|field| !known.contains(&field.as_str()))
        {
            let at = format!("/{}", part(field));
            let hint = hint(field, known);
            self.problem("field", at, format!("takes no field {field}{hint}"));
        }
        let id = match fields.get("id") {
            Some(Value::String(id)) => id.clone(),
            _ => {
                self.problem("id", "/id", "its id is a name, such as \"shop/order\"");
                String::new()
            }
        };
        let tools = fields.get("tools").map(|tools| match tools {
            Value::String(one) => vec![one.clone()],
            _ => self.texts("", "/tools", "tools", tools),
        });
        let output = fields
            .get("output")
            .and_then(|output| self.selector("its output", "/output", output));
        let steps = steps.iter().filter_map(|(id, step)| {
            let at = at_step(id);
            Some((id.clone(), self.step(&format!("step {id}"), &at, step)?))
        });
        Some(Flow {
            id,
            steps: steps.collect(),
            tools,
            output,
        })
    }

    fn selector(&mut self, of: &str, at: &str, value: &Value) -> Option<Selector> {
        match Selector::from_json(value, at) {
            Ok(selector) => Some(selector),
            Err((at, why)) => {
                self.problem("field", at, format!("{of}: {why}"));
                None
            }
        }
    }

    fn texts(&mut self, of: &str, at: &str, field: &str, value: &Value) -> Vec<String> {
        let of = if of.is_empty() {
            String::new()
        } else {
            format!("{of}: ")
        };
        let Some(all) = value.as_array() else {
            self.problem(
                "field",
                at,
                format!("{of}{field} is a list of names, got {value}"),
            );
            return Vec::new();
        };
        let read = |(n, one): (usize, &Value)| match one.as_str() {
            Some(text) => Some(text.to_owned()),
            None => {
                let why = format!("{of}{field} holds names, got {one}");
                self.problem("field", format!("{at}/{n}"), why);
                None
            }
        };
        all.iter().enumerate().filter_map(read).collect()
    }

    fn step(&mut self, of: &str, at: &str, doc: &Value) -> Option<Step> {
        let Some(all) = doc.as_object() else {
            self.problem("field", at, format!("{of}: is not an object"));
            return None;
        };
        let (kind, own) = self.kind_of(of, at, all)?;
        for field in all.keys() {
            let known = || [kind].into_iter().chain(own.iter().copied()).chain(PLACED);
            if !known().any(|one| one == field) {
                let at = format!("{at}/{}", part(field));
                let hint = hint(field, known().skip(1));
                let why = format!("{of}: a {kind} step takes no field {field}{hint}");
                self.problem("field", at, why);
            }
        }
        let fields = Fields { of, at, all };
        let kind = self.kind(kind, fields)?;
        let mut step = Step::new(kind);
        step.after = all
            .get("after")
            .map(|after| self.texts(of, &format!("{at}/after"), "after", after))
            .unwrap_or_default();
        step.input = self.read(fields, "input");
        step.when = self.read(fields, "when");
        step.on_failure = self.text(fields, "onFailure");
        step.compensate = self.text(fields, "compensate");
        step.timeout_ms = (self.count(fields, "timeoutMs", 1))
            .and_then(|_| all.get("timeoutMs").and_then(Value::as_f64));
        step.retry = self.retry(fields);
        Some(step)
    }

    /// The one kind a step has, and the fields of its own.
    fn kind_of(&mut self, of: &str, at: &str, all: &Map<String, Value>) -> Option<Kind> {
        let kinds: Vec<_> = KINDS
            .iter()
            .filter(|(kind, _)| all.contains_key(*kind))
            .collect();
        let names = |kinds: &mut dyn Iterator<Item = &(&'static str, _)>, with: &str| {
            let names: Vec<&str> = kinds.map(|(kind, _)| *kind).collect();
            names.join(with)
        };
        let every = names(&mut KINDS.iter(), ", ");
        match kinds[..] {
            [found] => Some(*found),
            [] => {
                let known = KINDS.iter().map(|(kind, _)| *kind);
                let slip = all.keys().filter(|key| !PLACED.contains(&key.as_str()));
                let slip = slip.map(|key| hint(key, known.clone()));
                let slip = slip
                    .reduce(|a, b| if a.is_empty() { b } else { a })
                    .unwrap_or_default();
                let why = format!(
                    "{of}: has none of {every}; a step has one, naming what it calls{slip}"
                );
                self.problem("kind", at, why);
                None
            }
            _ => {
                let both = names(&mut kinds.iter().copied(), " and ");
                let why =
                    format!("{of}: has {both}; a step has one of {every}, naming what it calls");
                self.problem("kind", at, why);
                None
            }
        }
    }

    fn retry(&mut self, fields: Fields<'_>) -> Option<Retry> {
        let Fields { of, at, all } = fields;
        let retry = all.get("retry")?;
        let retry_at = format!("{at}/retry");
        let Some(held) = retry.as_object() else {
            let why =
                format!("{of}: retry is {{ \"attempts\": 3, \"backoffMs\": 1000 }}, got {retry}");
            self.problem("field", retry_at, why);
            return None;
        };
        for field in held
            .keys()
            .filter(|key| *key != "attempts" && *key != "backoffMs")
        {
            let why = format!("{of}: retry takes attempts and backoffMs, not {field}");
            self.problem("field", format!("{retry_at}/{}", part(field)), why);
        }
        let (Some(attempts), Some(backoff)) = (held.get("attempts"), held.get("backoffMs")) else {
            let why =
                format!("{of}: retry needs attempts and backoffMs, 0 for no wait, got {retry}");
            self.problem("field", retry_at, why);
            return None;
        };
        let attempts = self.counted(
            of,
            &format!("{retry_at}/attempts"),
            "retry.attempts",
            attempts,
            1,
        )?;
        let backoff_at = format!("{retry_at}/backoffMs");
        let backoff_ms = self.counted(of, &backoff_at, "retry.backoffMs", backoff, 0)?;
        Some(Retry {
            attempts,
            backoff_ms,
        })
    }

    fn read(&mut self, fields: Fields<'_>, field: &str) -> Option<Selector> {
        let value = fields.all.get(field)?;
        self.selector(fields.of, &format!("{}/{field}", fields.at), value)
    }

    fn text(&mut self, fields: Fields<'_>, field: &str) -> Option<String> {
        let value = fields.all.get(field)?;
        let text = value.as_str().filter(|text| !text.is_empty());
        if text.is_none() {
            let why = format!("{}: {field} is a name, got {value}", fields.of);
            self.problem("field", format!("{}/{field}", fields.at), why);
        }
        text.map(ToOwned::to_owned)
    }

    /// Text that may be empty.
    fn said(&mut self, fields: Fields<'_>, field: &str) -> Option<String> {
        let value = fields.all.get(field)?;
        if value.is_string() {
            return value.as_str().map(ToOwned::to_owned);
        }
        let why = format!("{}: {field} is text, got {value}", fields.of);
        self.problem("field", format!("{}/{field}", fields.at), why);
        None
    }

    /// An empty `after` places a step nowhere, and is refused all the same
    /// inside another step.
    fn unplaced(&mut self, why: &str, at: &str, step: &Value) {
        let after = step.get("after").and_then(Value::as_array);
        if after.is_some_and(Vec::is_empty) {
            self.problem("placement", format!("{at}/after"), why);
        }
    }

    fn count(&mut self, fields: Fields<'_>, field: &str, least: u64) -> Option<u64> {
        let value = fields.all.get(field)?;
        self.counted(
            fields.of,
            &format!("{}/{field}", fields.at),
            field,
            value,
            least,
        )
    }

    fn counted(
        &mut self,
        of: &str,
        at: &str,
        field: &str,
        value: &Value,
        least: u64,
    ) -> Option<u64> {
        let whole = whole(value).filter(|n| *n >= least);
        if whole.is_none() {
            let must = if least > 0 {
                "a positive integer"
            } else {
                "a whole number"
            };
            let got = got(value);
            self.problem(
                "count",
                at,
                format!("{of}: {field} must be {must}, got {got}"),
            );
        }
        whole
    }

    fn address(
        &mut self,
        of: &str,
        at: &str,
        field: &str,
        value: &Value,
        among: Option<(&str, &Value)>,
    ) -> Option<Address> {
        let among = among.map(|(set, names)| {
            let set_at = at.rsplit_once('/').map_or(at, |(parent, _)| parent);
            (set, self.texts(of, &format!("{set_at}/{set}"), set, names))
        });
        if let Value::String(name) = value {
            if let Some((set, _)) = &among {
                let why = format!("{of}: {set} declares what a selector {field} may read; a {field} written as a name needs none");
                self.problem("address", at, why);
            }
            return Some(Address::Name(name.clone()));
        }
        if let Some((set, names)) = &among {
            if names.is_empty() {
                self.problem(
                    "address",
                    at,
                    format!("{of}: {set} must list one name at least"),
                );
            }
        }
        let from = self.selector(of, at, value)?;
        let among = among.map(|(_, names)| names);
        Some(Address::Read { from, among })
    }

    fn director(&mut self, fields: Fields<'_>, kind: &str) -> Option<Address> {
        let value = &fields.all[kind];
        let at = format!("{}/{kind}", fields.at);
        let Some(held) = value.as_object() else {
            return self.text(fields, kind).map(Address::Name);
        };
        let only = held.keys().all(|key| key == "ref" || key == "refs");
        if !only || !held.get("ref").is_some_and(Value::is_object) {
            let why = format!("{}: names an agent or a workflow by its ref, or as {{ \"ref\": <selector>, \"refs\"? }} for one read as the step starts", fields.of);
            self.problem("field", at, why);
            return None;
        }
        let among = held.get("refs").map(|names| ("refs", names));
        self.address(fields.of, &format!("{at}/ref"), "ref", &held["ref"], among)
    }

    fn placed(&mut self, fields: Fields<'_>) -> Placement {
        let pools = fields.all.get("pools").map(|names| ("pools", names));
        let at = format!("{}/pool", fields.at);
        let pool = match (fields.all.get("pool"), pools) {
            (Some(pool), pools) => self.address(fields.of, &at, "pool", pool, pools),
            (None, Some(_)) => {
                let why = format!("{}: pools needs a pool to declare", fields.of);
                self.problem("address", format!("{}/pools", fields.at), why);
                None
            }
            (None, None) => None,
        };
        let schedule_to_start_ms = self.count(fields, "scheduleToStartMs", 1);
        Placement {
            pool,
            schedule_to_start_ms,
        }
    }

    fn kind(&mut self, kind: &str, fields: Fields<'_>) -> Option<StepKind> {
        let Fields { of, at, all } = fields;
        let own = &all[kind];
        let own_at = format!("{at}/{kind}");
        Some(match kind {
            "run" => StepKind::Run {
                placed: self.placed(fields),
                director: self.director(fields, kind)?,
            },
            "tool" => StepKind::Tool(self.text(fields, kind)?),
            "call" => StepKind::Call(self.text(fields, kind)?),
            "send" => StepKind::Send {
                to: self.text(fields, kind)?,
                subject: self.said(fields, "subject"),
            },
            "receive" => StepKind::Receive {
                input: self.text(fields, kind)?,
                accepts: self.text(fields, "where"),
            },
            "compute" => StepKind::Compute(self.text(fields, kind)?),
            "map" => {
                self.unplaced(&format!("{of}: a map's step takes no after"), &own_at, own);
                StepKind::Map {
                    step: Box::new(self.step(&format!("{of}: its step"), &own_at, own)?),
                    concurrency: self.count(fields, "concurrency", 1),
                    tolerate: self.count(fields, "tolerate", 0),
                }
            }
            "loop" => {
                if !all.contains_key("while") {
                    self.problem("field", at, format!("{of}: a loop step needs a while, the function that says whether to go on"));
                }
                if !all.contains_key("maxIterations") {
                    self.problem(
                        "field",
                        at,
                        format!("{of}: a loop step needs a maxIterations, the most runs it makes"),
                    );
                }
                let most = self.count(fields, "maxIterations", 1);
                StepKind::Loop {
                    placed: self.placed(fields),
                    carry: self.text(fields, "carry"),
                    director: self.director(fields, kind)?,
                    again: self.text(fields, "while")?,
                    max_iterations: most?,
                }
            }
            "wait" => StepKind::Wait(self.due(of, &own_at, own)?),
            _ => {
                let Some(racers) = own.as_object() else {
                    self.problem(
                        "field",
                        own_at,
                        format!("{of}: a race's racers are an object"),
                    );
                    return None;
                };
                let racer = |(name, one): (&String, &Value)| {
                    let (of, at) = (format!("{of}: racer {name}"), inner_at(at, Some(name)));
                    let no = format!("{of}: a racer takes no after; it reads the race's input");
                    self.unplaced(&no, &at, one);
                    let step = self.step(&of, &at, one)?;
                    Some((name.clone(), step))
                };
                StepKind::Race(racers.iter().filter_map(racer).collect())
            }
        })
    }

    /// When a wait ends.
    fn due(&mut self, of: &str, at: &str, wait: &Value) -> Option<Due> {
        let form = "a wait is { \"forMs\": 1000 } or { \"until\": <selector> }";
        match (wait.get("forMs"), wait.get("until")) {
            _ if wait.as_object().map(Map::len) != Some(1) => {
                let why = format!("{of}: {form} and nothing more, got {wait}");
                self.problem("field", at, why);
                None
            }
            (None, Some(until)) => {
                let until = self.selector(of, &format!("{at}/until"), until)?;
                Some(Due::Until(until))
            }
            (Some(ms), None) => {
                let ms = self.counted(of, &format!("{at}/forMs"), "forMs", ms, 1)?;
                Some(Due::ForMs(ms))
            }
            _ => {
                self.problem("field", at, format!("{of}: {form}, got {wait}"));
                None
            }
        }
    }
}
