//! `DocumentBuilder` can say all that the format can: each field of each kind
//! of step and each selector of its schema, and documents made at random, read
//! into calls of the builder and compared with what they were read from.

use std::time::Duration;

use corbits_core::document::{
    accepts, call_op, compute, first_of, later, list, loop_while, map, object, race, receive, run,
    send, tool, wait, wait_until, DocumentBuilder, InvalidDocument, Later, NewStep, Object,
    StepRef, Unknown,
};
use corbits_core::{json, WorkflowDocument};
use serde_json::{Map, Value};

const S: Duration = Duration::from_secs(1);

#[test]
fn every_field_of_the_schema_can_be_said() {
    let mut doc = DocumentBuilder::new("all");
    let any: Later<Unknown> = doc.input();
    let text: Later<String> = any.path("text").read();
    doc.tools(["t"]);
    let first = doc.add(
        "tool",
        tool("t")
            .input(&any)
            .retry(2, S)
            .timeout(S)
            .on_failure_with("other", |why| tool("t").input(&why.code)),
    );
    let runs = run(text.among(["a", "b"]))
        .pool(text.among(["eu"]))
        .schedule_to_start(S)
        .retry(1, S)
        .timeout(S);
    doc.add("run", runs.input(first_of([&first, &doc.step("other")])));
    doc.add(
        "op",
        call_op("m:o")
            .input(object().merge(&any).with("k", 1))
            .retry(1, S)
            .compensate("clean"),
    );
    doc.add("clean", tool("t").input(doc.step::<Unknown>("op").error()));
    doc.add(
        "send",
        send("a@b.c").subject("Hi").input(list([&text])).retry(1, S),
    );
    doc.add(
        "receive",
        receive("m:i").accepts("mine").input(&text).timeout(S),
    );
    let done = doc.add("compute", compute("f").input(&any));
    doc.add(
        "map",
        map(tool("t"))
            .input(any.path("items"))
            .concurrency(2)
            .tolerate(1)
            .after(&done),
    );
    let again = doc.add(
        "loop",
        loop_while("a", "more", 3)
            .carry("next")
            .pool(text.among(["eu"]))
            .schedule_to_start(S)
            .input("go"),
    );
    doc.add(
        "wait",
        wait(S)
            .input(&again.iterations)
            .when(any.path("vip").equals(true)),
    );
    doc.add("until", wait_until(&text).input(later!("x")));
    doc.add(
        "race",
        race()
            .racer("a", run("a"))
            .racer("b", wait_until(&text))
            .input(&any),
    );
    doc.output(later!("done"));
    let made = doc.build().unwrap_or_else(|why| panic!("{why}"));

    let schema = WorkflowDocument::schema();
    let made = made.as_json();
    let mut asked = 0;
    for one in schema["$defs"]["step"]["oneOf"].as_array().unwrap() {
        let kind = one["required"][0].as_str().unwrap();
        for field in one["properties"].as_object().unwrap().keys() {
            // Fields every kind has are said once.
            let shared = [
                "after",
                "input",
                "onFailure",
                "compensate",
                "when",
                "timeoutMs",
            ]
            .contains(&field.as_str());
            let said = made["steps"]
                .as_object()
                .unwrap()
                .values()
                .any(|step| (shared || step.get(kind).is_some()) && step.get(field).is_some());
            assert!(said, "{kind}.{field}");
            asked += 1;
        }
    }
    let text = made.to_string();
    for one in schema["$defs"]["selector"]["oneOf"].as_array().unwrap() {
        let kind = one["required"][0].as_str().unwrap();
        assert!(text.contains(&format!("{{\"{kind}\":")), "{kind}");
        asked += 1;
    }
    assert!(asked > 80, "{asked} were asked");
}

struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from((self.0 >> 11) % sides as u64).unwrap()
    }
    fn of<T: Clone>(&mut self, all: &[T]) -> T {
        all[self.roll(all.len())].clone()
    }
    fn one_in(&mut self, n: usize) -> bool {
        self.roll(n) == 0
    }

    fn selector(&mut self, before: &[String], deep: usize) -> Value {
        match self.roll(if deep == 0 { 4 } else { 12 }) {
            0 | 1 => {
                json!({ "from": self.of(&["input", "input.a", "input.a.b[0].c", "input.l[2]"]) })
            }
            2 if !before.is_empty() => {
                let field = self.of(&[
                    "output",
                    "output",
                    "output.x",
                    "output[1].y",
                    "input",
                    "error.message",
                ]);
                json!({ "from": format!("steps.{}.{field}", self.of(before)) })
            }
            2 | 3 => {
                json!({ "literal": self.of(&[json!(1), json!("a"), json!(null), json!(true), json!([1, "b"]), json!({ "from": "input" }), json!(-2.5)]) })
            }
            4 | 5 => {
                let mut all = Map::new();
                for key in ["a", "b", "c.d", ""] {
                    if self.one_in(2) {
                        all.insert(key.into(), self.selector(before, deep - 1));
                    }
                }
                json!({ "object": all })
            }
            6 => json!({ "list": self.many(before, deep, 0) }),
            7 | 8 => json!({ "firstOf": self.many(before, deep, 1) }),
            9 | 10 => {
                json!({ "equals": [self.selector(before, deep - 1), self.selector(before, deep - 1)] })
            }
            _ => json!({ "merge": self.many(before, deep, 1) }),
        }
    }
    fn many(&mut self, before: &[String], deep: usize, least: usize) -> Vec<Value> {
        (0..least + self.roll(3))
            .map(|_| self.selector(before, deep - 1))
            .collect()
    }

    fn address(&mut self, before: &[String]) -> Value {
        match self.roll(4) {
            0 => json!({ "ref": self.selector(before, 0) }),
            1 => json!({ "ref": self.selector(before, 0), "refs": ["a", "b"] }),
            _ => json!(self.of(&["writer", "a/b"])),
        }
    }

    /// The fields of its kind, `placed` for a step of the document itself.
    fn step(&mut self, before: &[String], placed: bool) -> Value {
        let kinds = [
            "tool", "run", "call", "send", "receive", "compute", "loop", "wait", "map", "race",
        ];
        let kind = self.of(&kinds[..if placed { 10 } else { 8 }]);
        let mut step = json!({});
        match kind {
            "run" | "loop" => {
                step[kind] = self.address(before);
                if self.one_in(3) {
                    step["pool"] = json!("eu");
                } else if self.one_in(4) {
                    step["pool"] = self.selector(before, 0);
                    if self.one_in(2) {
                        step["pools"] = json!(["eu", "us"]);
                    }
                }
                if self.one_in(4) {
                    step["scheduleToStartMs"] = json!(5000);
                }
            }
            "wait" if self.one_in(2) => step["wait"] = json!({ "until": self.selector(before, 1) }),
            "wait" => step["wait"] = json!({ "forMs": 1 + self.roll(9) }),
            "map" => step["map"] = self.step(before, false),
            "race" => {
                step["race"] = json!({});
                for name in ["one", "two", "three"].into_iter().take(1 + self.roll(3)) {
                    step["race"][name] = loop {
                        let racer = self.step(before, false);
                        if ["call", "send", "compute"]
                            .iter()
                            .all(|kind| racer.get(kind).is_none())
                        {
                            break racer;
                        }
                    };
                }
            }
            "call" | "receive" => step[kind] = json!("m:x"),
            _ => step[kind] = json!("x"),
        }
        let mut maybe = |field: &str, on: &[&str], value: Value| {
            if (on.is_empty() || on.contains(&kind)) && self.one_in(3) {
                step[field] = value;
            }
        };
        maybe("subject", &["send"], json!("Hi"));
        maybe("where", &["receive"], json!("mine"));
        maybe("concurrency", &["map"], json!(2));
        maybe("tolerate", &["map"], json!(1));
        maybe("carry", &["loop"], json!("next"));
        maybe(
            "retry",
            &["tool", "run", "call", "send"],
            json!({ "attempts": 2, "backoffMs": 10 }),
        );
        if kind != "race" {
            maybe("timeoutMs", &[], json!(700));
        }
        if kind == "loop" {
            step["while"] = json!("more");
            step["maxIterations"] = json!(3);
        }
        if placed {
            if self.one_in(2) {
                step["input"] = self.selector(before, 2);
            }
            if self.one_in(4) {
                step["when"] = self.selector(before, 1);
            }
            if !before.is_empty() && self.one_in(3) {
                step["after"] = json!([self.of(before)]);
            }
            if self.one_in(8) {
                step[self.of(&["onFailure", "compensate"])] =
                    json!(self.of(&["s1", "s2", "s3", "s4"]));
            }
        }
        step
    }

    fn document(&mut self) -> Value {
        let mut ids: Vec<String> = Vec::new();
        let mut steps = Map::new();
        for n in 0..=self.roll(6) {
            steps.insert(format!("s{n}"), self.step(&ids, true));
            ids.push(format!("s{n}"));
        }
        let mut document = json!({ "id": "random/one", "steps": steps });
        if self.one_in(3) {
            document["tools"] = json!(["x", "y"]);
        }
        if self.one_in(3) {
            document["output"] = self.selector(&ids, 2);
        }
        document
    }
}

/// A selector as the builder's calls.
fn read(doc: &DocumentBuilder, of: &Value) -> Later<Unknown> {
    let (kind, held) = of.as_object().unwrap().iter().next().unwrap();
    let many = || held.as_array().unwrap().iter().map(|one| read(doc, one));
    match kind.as_str() {
        "from" => {
            let path = held.as_str().unwrap();
            if let Some(rest) = path.strip_prefix("steps.") {
                let (id, rest) = rest.split_once('.').unwrap();
                let step: StepRef<Unknown> = doc.step(id);
                let at = rest.find(['.', '[']).unwrap_or(rest.len());
                let (field, rest) = rest.split_at(at);
                let field = match field {
                    "output" => step.read(),
                    "input" => step.input(),
                    _ => step.error().read(),
                };
                return inside(field, rest);
            }
            inside(doc.input(), &path["input".len()..])
        }
        "literal" => later!(held).read(),
        "object" => {
            let fields = held.as_object().unwrap().iter();
            fields
                .fold(object(), |all, (key, one)| all.with(key, read(doc, one)))
                .read()
        }
        "list" => list(many()).read(),
        "firstOf" => first_of(many()),
        "equals" => many().next().unwrap().equals(many().nth(1).unwrap()).read(),
        "merge" => many().fold(object(), Object::merge).read(),
        _ => unreachable!(),
    }
}

fn inside(of: Later<Unknown>, rest: &str) -> Later<Unknown> {
    if let Some(index) = rest.strip_prefix('[') {
        let (index, rest) = index.split_once(']').unwrap();
        let of: Later<Vec<Unknown>> = of.read();
        return inside(of.at(index.parse().unwrap()), rest);
    }
    match rest.strip_prefix('.') {
        Some(rest) => of.path(rest),
        None => of,
    }
}

struct Said<'a>(&'a Value);
impl Said<'_> {
    fn text(&self, field: &str) -> Option<String> {
        Some(self.0.get(field)?.as_str()?.to_owned())
    }
    fn count(&self, field: &str) -> Option<u32> {
        Some(u32::try_from(self.0.get(field)?.as_u64()?).unwrap())
    }
    fn time(&self, field: &str) -> Option<Duration> {
        Some(Duration::from_millis(self.0.get(field)?.as_u64()?))
    }
}

type Kinded<O, K> = NewStep<O, Unknown, K>;

fn placed<O, I, K>(
    doc: &DocumentBuilder,
    of: &Value,
    mut step: NewStep<O, I, K>,
) -> NewStep<O, I, K>
where
    Later<Unknown>: accepts::Reads<I>,
{
    for id in of
        .get("after")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        step = step.after(id.as_str().unwrap());
    }
    if let Some(input) = of.get("input") {
        step = step.input(read(doc, input));
    }
    if let Some(when) = of.get("when") {
        step = step.when(read(doc, when));
    }
    if let Some(id) = Said(of).text("onFailure") {
        step = step.on_failure(id);
    }
    if let Some(id) = Said(of).text("compensate") {
        step = step.compensate(id);
    }
    step
}
fn ends<O, I, K: accepts::Ends>(of: &Value, step: NewStep<O, I, K>) -> NewStep<O, I, K> {
    match Said(of).time("timeoutMs") {
        Some(time) => step.timeout(time),
        None => step,
    }
}
fn retries<O, I, K: accepts::Retries>(of: &Value, step: NewStep<O, I, K>) -> NewStep<O, I, K> {
    match of.get("retry") {
        Some(retry) => step.retry(
            Said(retry).count("attempts").unwrap(),
            Said(retry).time("backoffMs").unwrap(),
        ),
        None => step,
    }
}
fn pooled<O, K: accepts::Pooled>(
    doc: &DocumentBuilder,
    of: &Value,
    mut step: Kinded<O, K>,
) -> Kinded<O, K> {
    let names = of.get("pools").map(|names| {
        names
            .as_array()
            .unwrap()
            .iter()
            .map(|one| one.as_str().unwrap().to_owned())
    });
    step = match (of.get("pool"), names) {
        (None, _) => step,
        (Some(Value::String(name)), _) => step.pool(name),
        (Some(pool), None) => step.pool(read(doc, pool)),
        (Some(pool), Some(names)) => step.pool(read(doc, pool).read::<String>().among(names)),
    };
    match Said(of).time("scheduleToStartMs") {
        Some(time) => step.schedule_to_start(time),
        None => step,
    }
}

/// Does `$then` with the step, of whichever kind it is.
macro_rules! with_step {
    ($doc:expr, $of:expr, |$step:ident| $then:expr, $more:tt) => {{
        let (doc, of): (&DocumentBuilder, &Value) = ($doc, $of);
        let said = Said(of);
        if let Some(name) = said.text("tool") {
            let $step = ends(of, retries(of, tool(name)));
            $then
        } else if let Some(name) = said.text("receive") {
            let mut step = ends(of, receive(name));
            if let Some(function) = said.text("where") { step = step.accepts(function); }
            let $step = step;
            $then
        } else if let Some(time) = of.get("wait") {
            let $step = ends(of, match time.get("until") {
                Some(until) => wait_until(read(doc, until)),
                None => wait(Said(time).time("forMs").unwrap()),
            });
            $then
        } else if let Some(director) = of.get("run") {
            let step = match director {
                Value::String(name) => run(name),
                read_one => match read_one.get("refs") {
                    Some(_) => run(read(doc, &read_one["ref"]).read::<String>().among(["a", "b"])),
                    None => run(read(doc, &read_one["ref"])),
                },
            };
            let $step = ends(of, retries(of, pooled(doc, of, step)));
            $then
        } else if let Some(director) = of.get("loop") {
            let again = said.text("while").unwrap();
            let most = said.count("maxIterations").unwrap();
            let mut step = match director {
                Value::String(name) => loop_while(name, again, most),
                read_one => match read_one.get("refs") {
                    Some(_) => loop_while(read(doc, &read_one["ref"]).read::<String>().among(["a", "b"]), again, most),
                    None => loop_while(read(doc, &read_one["ref"]), again, most),
                },
            };
            if let Some(function) = said.text("carry") { step = step.carry(function); }
            let $step = ends(of, pooled(doc, of, step));
            $then
        } else {
            with_step!(@$more doc, of, said, |$step| $then)
        }
    }};
    (@racer $doc:ident, $of:ident, $said:ident, |$step:ident| $then:expr) => { unreachable!("{}", $of) };
    (@item $doc:ident, $of:ident, $said:ident, |$step:ident| $then:expr) => {
        if let Some(name) = $said.text("call") {
            let $step = ends($of, retries($of, call_op(name)));
            $then
        } else if let Some(name) = $said.text("send") {
            let mut step = ends($of, retries($of, send(name)));
            if let Some(subject) = $said.text("subject") { step = step.subject(subject); }
            let $step = step;
            $then
        } else {
            let $step = ends($of, compute($said.text("compute").unwrap()));
            $then
        }
    };
}

fn rebuilt(from: &Value) -> Result<WorkflowDocument, InvalidDocument> {
    let mut doc = DocumentBuilder::new(from["id"].as_str().unwrap());
    if let Some(tools) = from.get("tools") {
        doc.tools(
            tools
                .as_array()
                .unwrap()
                .iter()
                .map(|one| one.as_str().unwrap()),
        );
    }
    for (id, of) in from["steps"].as_object().unwrap() {
        if let Some(racers) = of.get("race") {
            let mut step = race();
            for (name, racer) in racers.as_object().unwrap() {
                step = with_step!(&doc, racer, |racer| step.racer(name, racer), racer);
            }
            let step = placed(&doc, of, step);
            doc.add(id, step);
        } else if let Some(item) = of.get("map") {
            with_step!(
                &doc,
                item,
                |item| {
                    let mut step = map(item);
                    if let Some(most) = Said(of).count("concurrency") {
                        step = step.concurrency(most);
                    }
                    step = ends(of, placed(&doc, of, step));
                    match Said(of).count("tolerate") {
                        Some(failures) => {
                            let step = step.tolerate(failures);
                            doc.add(id, step);
                        }
                        None => {
                            doc.add(id, step);
                        }
                    }
                },
                item
            );
        } else {
            with_step!(
                &doc,
                of,
                |step| {
                    let step = placed(&doc, of, step);
                    doc.add(id, step);
                },
                item
            );
        }
    }
    if let Some(output) = from.get("output") {
        let output = read(&doc, output);
        doc.output(output);
    }
    doc.build()
}

/// What the builder says in its own words, and the format's for it.
const WORDS: [(&str, &str); 6] = [
    (
        "read it by `.or(..)`, ending in a value known now (`firstOf` in JSON)",
        "read it inside firstOf, with what to read instead",
    ),
    ("its `.or(..)` (none of", "firstOf (none of"),
    (
        "end it in a value known now",
        "give it an operand that has one",
    ),
    ("by `.or(..)` (`firstOf` in JSON)", "through firstOf"),
    ("`.on_failure(..)`", "onFailure"),
    ("`.compensate(..)`", "compensate"),
];

#[test]
fn random_documents_there_and_back() {
    let (mut well, mut refused) = (0, 0);
    let mut codes = std::collections::BTreeMap::new();
    for seed in 1..=2_000u64 {
        let document = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15)).document();
        let read = WorkflowDocument::from_json(document.clone());
        let made = rebuilt(&document);
        match (read, made) {
            (Ok(read), Ok(made)) => {
                assert_eq!(read.as_json(), made.as_json(), "seed {seed}");
                let again = DocumentBuilder::from(&made).build().unwrap();
                assert_eq!(again.as_json(), made.as_json());
                well += 1;
            }
            (Err(read), Err(made)) => {
                assert_eq!(
                    read.code(),
                    made.code(),
                    "seed {seed}\n{read}\n{made}\n{document:#}"
                );
                let of_format =
                    |made: String, (here, there): &(&str, &str)| made.replace(here, there);
                let words = WORDS.iter().fold(made.to_string(), of_format);
                assert_eq!(read.to_string(), words, "seed {seed}");
                *codes.entry(read.code()).or_insert(0) += 1;
                refused += 1;
            }
            (read, made) => panic!("seed {seed}: {read:?} {made:?}\n{document:#}"),
        }
    }
    let said = format!("{well} the same, {refused} refused alike: {codes:?}");
    assert!(well > 1_000 && codes.len() > 5, "{said}");
}
