//! `#[tool]` and `#[derive(Shaped)]`: that a shape says what `serde` does, and
//! what the macros take. What they refuse is in `macros/refused.rs`, programs that
//! do not compile.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use corbits_core::event::shapes::ToolCall;
use corbits_core::testing::TestRun;
use corbits_core::{
    json, tool, Agent, Arguments, DirectorFn, Failure, On, Shape, Shaped, ToolAnswer, ToolUse,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

// --- the derive against serde ---

/// Every case there is, on fields and on variants.
macro_rules! cased {
    ($($name:ident $of:ident $case:literal),+) => {$(
        #[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
        #[serde(rename_all = $case)]
        struct $name { plain: u32, of_two: u32, _led: u32, two_under: u32, a_b_c1: u32 }

        #[derive(Debug, PartialEq, Serialize, Deserialize, Shaped)]
        #[serde(rename_all = $case)]
        enum $of { Plain, OfTwo, HTTPCode, A1b }
    )+

        #[test]
        fn a_shape_has_the_names_that_serde_gives() {
            $(
                let all = $name { plain: 1, of_two: 2, _led: 3, two_under: 4, a_b_c1: 5 };
                named(&all);
                let shape = $of::shape().schema();
                let all = json!([$of::Plain, $of::OfTwo, $of::HTTPCode, $of::A1b]);
                assert_eq!(shape["enum"], all, $case);
            )+
        }
    };
}

cased!(
    Lower OfLower "lowercase", Upper OfUpper "UPPERCASE", Pascal OfPascal "PascalCase",
    Camel OfCamel "camelCase", Snake OfSnake "snake_case",
    Screaming OfScreaming "SCREAMING_SNAKE_CASE", Kebab OfKebab "kebab-case",
    ScreamingKebab OfScreamingKebab "SCREAMING-KEBAB-CASE"
);

fn named<T: Serialize + Shaped>(all: &T) {
    let written = json!(all);
    let shape = T::shape().schema();
    let names = |of: &Value| {
        of.as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(names(&shape["properties"]), names(&written));
    assert_eq!(T::shape().issues(&written), Vec::<String>::new());
}

fn seven() -> u32 {
    7
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
#[serde(rename_all = "kebab-case")]
enum Kind {
    FirstClass,
    #[serde(rename = "2nd")]
    Second,
    #[serde(skip)]
    Never,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
#[serde(deny_unknown_fields)]
struct Closed {
    r#type: Kind,
    #[serde(default)]
    note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
#[serde(rename_all = "camelCase")]
struct Everything {
    a_flag: bool,
    small: u8,
    below: i16,
    #[serde(default = "seven")]
    seven: u32,
    real: f64,
    words: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    left_out: Option<Box<Closed>>,
    #[serde(rename = "LIST")]
    list: Vec<Closed>,
    by_name: BTreeMap<String, Option<u32>>,
    #[serde(skip)]
    held: u32,
    any: Value,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Shaped)]
#[serde(default)]
struct Defaulted {
    n: u32,
    of: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
struct Page<T> {
    items: Vec<T>,
    next: Option<Box<T>>,
}

/// Whatever comes, in an order that is the same each time.
struct Chance(u64);

impl Chance {
    fn below(&mut self, most: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963);
        usize::try_from(self.0 >> 33).unwrap() % most
    }

    /// `value` with some part of it another.
    fn bent(&mut self, value: &Value) -> Value {
        const OTHERS: usize = 13;
        if self.below(5) == 0 {
            let others: [Value; OTHERS] = [
                Value::Null,
                json!(true),
                json!(0),
                json!(-1),
                json!(255),
                json!(256),
                json!(70_000),
                json!(1.5),
                json!(1.0),
                json!("first-class"),
                json!("Never"),
                json!([]),
                json!({}),
            ];
            return others[self.below(OTHERS)].clone();
        }
        match value {
            Value::Array(items) => {
                let mut items: Vec<_> = items.iter().map(|item| self.bent(item)).collect();
                if self.below(6) == 0 {
                    items.pop();
                }
                items.into()
            }
            Value::Object(fields) => {
                let mut bent = serde_json::Map::new();
                for (name, value) in fields {
                    if self.below(8) != 0 {
                        bent.insert(name.clone(), self.bent(value));
                    }
                }
                if self.below(8) == 0 {
                    bent.insert("held".into(), json!(1));
                }
                bent.into()
            }
            other => other.clone(),
        }
    }
}

/// What `serde` writes its shape takes, and what the shape takes `serde`
/// reads: a model that does as it is told is never told off.
fn agrees<T>(values: &[T])
where
    T: Shaped + Serialize + DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let shape = T::shape();
    let mut chance = Chance(1);
    let (mut taken, mut refused) = (0, 0);
    for value in values {
        let written = json!(value);
        assert_eq!(shape.issues(&written), Vec::<String>::new(), "{written}");
        assert_eq!(&T::deserialize(&written).unwrap(), value);
        for _ in 0..4_000 {
            let bent = chance.bent(&written);
            if shape.issues(&bent).is_empty() {
                taken += 1;
                let read = T::deserialize(&bent);
                assert!(read.is_ok(), "{bent}: {}", read.unwrap_err());
            } else {
                refused += 1;
            }
        }
    }
    assert!(
        taken > 50 && refused > 50,
        "{taken} taken, {refused} refused"
    );
}

#[test]
fn a_shape_takes_what_serde_does() {
    let closed = |r#type: Kind| Closed {
        r#type,
        note: "a note".into(),
    };
    let all = Everything {
        a_flag: true,
        small: 255,
        below: -3,
        seven: 1,
        real: 1.5,
        words: Some("said".into()),
        left_out: Some(Box::new(closed(Kind::Second))),
        list: vec![closed(Kind::FirstClass), closed(Kind::Second)],
        by_name: BTreeMap::from([("one".into(), Some(1)), ("none".into(), None)]),
        held: 0,
        any: json!({ "of": ["any", 1] }),
    };
    let few = Everything {
        words: None,
        left_out: None,
        list: Vec::new(),
        ..all.clone()
    };
    agrees(&[all, few]);
    agrees(&[closed(Kind::FirstClass)]);
    agrees(&[Defaulted { n: 1, of: vec![2] }]);
    agrees(&[Page {
        items: vec![closed(Kind::Second)],
        next: Some(Box::new(closed(Kind::Second))),
    }]);
    assert!(serde_json::to_value(Kind::Never).is_err());
}

/// One enum, as `serde` can write it.
macro_rules! tagged {
    ($($name:ident $(#[$of:meta])*),+ $(,)?) => {$(
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
        $(#[$of])*
        enum $name {
            /// Name a price.
            Offer {
                /// In cents.
                price_of: u32,
                say: Option<String>,
                #[serde(default)]
                last: bool,
            },
            #[serde(rename = "take-it", rename_all = "UPPERCASE")]
            Accept { price_of: f64 },
            Said(Closed),
            /// Walk away.
            GoAway,
            #[serde(skip)]
            Never(u32),
        }

        impl $name {
            fn each() -> Vec<Self> {
                let note = String::from("a note");
                let said = Closed { r#type: Kind::Second, note };
                vec![
                    Self::Offer { price_of: 5, say: Some("well".into()), last: true },
                    Self::Offer { price_of: 0, say: None, last: false },
                    Self::Accept { price_of: 1.5 },
                    Self::Said(said),
                    Self::GoAway,
                ]
            }
        }
    )+

        #[test]
        fn an_enum_takes_what_serde_does_however_it_is_tagged() {
            $(
                agrees(&$name::each());
                assert!(serde_json::to_value($name::Never(1)).is_err());
            )+
        }
    };
}

tagged!(
    Outside #[serde(rename_all = "camelCase", rename_all_fields = "camelCase")],
    Inside #[serde(tag = "next", rename_all = "camelCase", rename_all_fields = "camelCase")],
    InsideClosed #[serde(tag = "next", deny_unknown_fields)],
    Beside #[serde(tag = "next", content = "with", rename_all = "snake_case")],
    BesideClosed #[serde(tag = "next", content = "with", deny_unknown_fields)],
);

#[test]
fn a_variant_holds_what_it_can_be_tagged_with() {
    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
    enum Any {
        Text(String),
        Maybe(Option<u32>),
        Many(Vec<Inside>),
        Page(Page<Beside>),
    }
    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
    #[serde(tag = "t", content = "c")]
    enum AnyBeside {
        Text(String),
        Maybe(Option<u32>),
        Many(Vec<Outside>),
    }
    // One tag in another: the inner says its own beside it.
    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Shaped)]
    #[serde(tag = "who")]
    enum Nested {
        Us(Inside),
        Them(BTreeMap<String, u32>),
        Nobody,
    }
    let page = Page {
        items: Beside::each(),
        next: None,
    };
    agrees(&[
        Any::Text("a".into()),
        Any::Maybe(None),
        Any::Maybe(Some(1)),
        Any::Many(Inside::each()),
        Any::Page(page),
    ]);
    agrees(&[
        AnyBeside::Text("a".into()),
        AnyBeside::Maybe(None),
        AnyBeside::Maybe(Some(1)),
        AnyBeside::Many(Outside::each()),
    ]);
    let us = Inside::each().into_iter().map(Nested::Us);
    let them = Nested::Them(BTreeMap::from([("ann".into(), 1), ("bob".into(), 2)]));
    let all: Vec<_> = us.chain([them, Nested::Nobody]).collect();
    agrees(&all);
    // Left out as `serde` lets it be.
    assert!(AnyBeside::deserialize(json!({ "t": "Maybe" })).is_ok());
    assert!(AnyBeside::shape()
        .issues(&json!({ "t": "Maybe" }))
        .is_empty());
}

#[test]
fn a_tagged_enum_tells_a_model_what_it_may_send_and_what_was_wrong() {
    let schema = Inside::shape().schema();
    let offer = json!({
        "type": "object",
        "description": "Name a price.",
        "properties": {
            "next": { "enum": ["offer"] },
            "priceOf": {
                "type": "integer", "minimum": 0, "maximum": u32::MAX, "description": "In cents.",
            },
            "say": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
            "last": { "type": "boolean" },
        },
        "required": ["next", "priceOf"],
    });
    assert_eq!(schema["anyOf"][0], offer);
    let walks = json!({
        "type": "object",
        "description": "Walk away.",
        "properties": { "next": { "enum": ["goAway"] } },
        "required": ["next"],
    });
    assert_eq!(schema["anyOf"][3], walks);
    assert_eq!(schema["anyOf"].as_array().unwrap().len(), 4);

    let issues = |value| Inside::shape().issues(&value);
    assert_eq!(
        issues(json!({ "next": "offer", "priceOf": 1, "last": 1 })),
        ["last must be a boolean (was 1)"]
    );
    let which = r#"next must be "offer" or "take-it" or "said" or "goAway""#;
    assert_eq!(
        issues(json!({ "next": "stay" })),
        [format!(r#"{which} (was "stay")"#)]
    );
    assert_eq!(issues(json!({})), [format!("{which} (was missing)")]);
    assert_eq!(
        Outside::shape().issues(&json!({ "said": { "type": "2nd", "note": 1 } })),
        ["said.note must be a string (was 1)"]
    );
}

#[test]
#[should_panic(expected = "variant Text has no place for its tag `type`")]
fn a_tag_beside_what_is_no_object_says_so() {
    #[derive(Shaped)]
    #[serde(tag = "type")]
    #[allow(dead_code)]
    enum Said {
        Text(String),
    }
    Said::shape();
}

#[test]
fn doc_comments_are_what_a_model_reads() {
    /// One line
    /// and its end.
    ///
    /// Another paragraph.
    #[derive(Shaped)]
    #[allow(dead_code)]
    struct Said {
        /** A block
         * of two lines. */
        block: u32,
        #[doc = "By hand."]
        by_hand: Option<u32>,
        silent: u32,
    }
    let shape = Said::shape().schema();
    assert_eq!(
        shape["description"],
        "One line and its end.\n\nAnother paragraph."
    );
    let of = |name: &str| &shape["properties"][name]["description"];
    assert_eq!(of("block"), "A block of two lines.");
    assert_eq!(of("by_hand"), "By hand.");
    assert_eq!(of("silent"), &Value::Null);
}

#[test]
#[should_panic(expected = "has no end: it holds itself through another type")]
fn types_that_hold_each_other_say_so() {
    #[derive(Shaped)]
    #[allow(dead_code)]
    struct Chicken {
        lays: Vec<Egg>,
    }
    #[derive(Shaped)]
    #[allow(dead_code)]
    struct Egg {
        hatches: Option<Box<Chicken>>,
    }
    Chicken::shape();
}

// --- #[tool] ---

struct Shop(&'static str);

/// Finds a thing.
#[tool(name = "find-it", needs_approval)]
async fn find(
    #[with] shop: Arc<Shop>,
    /// What to look for.
    r#type: String,
    #[serde(default)] object: u32,
    // Named as the macro's own.
    sent: Option<u32>,
    used: ToolUse,
) -> Result<ToolAnswer, Failure> {
    let id = &used.call.id;
    Ok(format!("{} {}: {type} {object} {sent:?} {id}", shop.0, find::NAME).into())
}

/// Adds.
#[tool]
fn add(mut a: i64, b: i64) -> i64 {
    a += b;
    a
}

/// Does nothing.
#[tool]
fn rest() {}

/// Is in no build.
#[cfg(any())]
#[tool]
fn never(nothing: NoSuchType) {}

async fn answers(tool: corbits_core::Tool, arguments: Value) -> Value {
    let call = json!({ "id": "c1", "name": "t", "arguments": arguments });
    let call: ToolCall = serde_json::from_value(call).unwrap();
    // The context of a call that a run makes.
    let seen = Arc::new(std::sync::Mutex::new(None));
    let kept = seen.clone();
    let of = corbits_core::Tool::with_shape("t", "", Shape::object(), move |used: ToolUse| {
        *kept.lock().unwrap() = Some(used.context);
        async { Ok::<_, Failure>("") }
    });
    let model = corbits_core::testing::Scripted::new([
        corbits_core::testing::call_tool("t", json!({})),
        corbits_core::testing::say("done"),
    ]);
    let runtime = corbits_core::LocalRuntime::builder().inference(model);
    let agent = Agent::new("a").tool(of);
    runtime.build().unwrap().run(&agent, "go").await.unwrap();
    let context = seen.lock().unwrap().take().unwrap();
    json!(tool.call(call, context).await)
}

#[tokio::test]
async fn a_tool_is_its_function() {
    let tool = find::tool(Arc::new(Shop("ann")));
    let definition = json!(tool.definition());
    assert_eq!(definition["name"], "find-it");
    assert_eq!(definition["description"], "Finds a thing.");
    let schema = &definition["inputSchema"];
    assert_eq!(schema["required"], json!(["type"]));
    let about = &schema["properties"]["type"]["description"];
    assert_eq!(about, "What to look for.");
    assert_eq!((find::NAME, find::TOOL.as_str()), ("find-it", "find-it"));

    let found = answers(tool, json!({ "type": "tea" })).await;
    assert_eq!(found["content"], "ann find-it: tea 0 None c1");
    let sum = answers(add::tool(), json!({ "a": 1, "b": 2 })).await;
    assert_eq!(sum["content"], add(1, 2).to_string());
    let wrong = answers(add::tool(), json!({ "a": 1 })).await;
    assert_eq!(wrong["isError"], true);
    assert_eq!(
        answers(rest::tool(), json!({})).await["isError"],
        Value::Null
    );
    rest();
}

/// What is written for a tool reads its own calls.
#[test]
fn a_call_is_its_arguments() {
    let director = DirectorFn::new("test/adds", "1", |run| {
        match run.on() {
            On::Started => run.call(add { a: 1, b: 2 }),
            On::ToolReply(add::NAME, reply) => {
                let sum = reply.read(add::TOOL)?;
                run.complete(sum);
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director.tool(add::tool()), ());
    let called = run.called(add::TOOL);
    assert_eq!((called[0].a, called[0].b), (1, 2));
    run.tool_replies(add::TOOL, 3);
    assert_eq!(run.output::<i64>().unwrap(), 3);
}

/// `()` is no arguments, whoever calls and whoever reads the call.
#[test]
fn a_tool_of_no_arguments_is_called_with_nothing() {
    const REST: corbits_core::ToolName<(), ()> = corbits_core::ToolName::new("rest");

    async fn rests(flow: corbits_core::Flow, (): ()) -> Result<(), Failure> {
        flow.call_tool(REST, &()).await
    }

    let director = DirectorFn::new("test/rests", "1", |run| {
        match run.on() {
            On::Started => run.call_tool(REST, &()),
            On::ToolReply(rest::NAME, reply) => {
                reply.read(REST)?;
                run.complete("rested");
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director.tool(rest::tool()), ());
    assert_eq!(json!(run.tool_calls()[0].arguments), json!({}));
    assert_eq!(run.called(REST), [()]);
    assert_eq!(run.called(rest::TOOL).len(), 1);
    run.tool_replies(REST, ());
    assert_eq!(run.output(), Ok("rested".to_string()));

    let rests = corbits_core::Workflow::new("test/rests", "1", rests).tool(rest::tool());
    let run = TestRun::start(rests, ());
    assert_eq!(run.called(REST), [()]);
}

/// An `Arguments` by hand is the same thing.
#[test]
fn arguments_are_written_by_hand_too() {
    #[derive(Serialize, Deserialize, Shaped)]
    struct Add {
        a: i64,
    }
    impl Arguments for Add {
        type Output = i64;
        const NAME: &'static str = "add";
    }
    assert_eq!(Add::TOOL.as_str(), add::NAME);
}

// --- the macros as compilers ---

/// Runs `cargo <verb>` on a crate of these targets, and answers whether it
/// was well and what `rustc` said, a message a line.
fn built(name: &str, verb: &str, manifest: &str, files: &[(String, String)]) -> (bool, Vec<Value>) {
    let core = env!("CARGO_MANIFEST_DIR");
    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(root.join("src"));
    for (path, text) in files {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let manifest = format!(
        "[package]\nname = \"{name}\"\nversion = \"0.0.0\"\n{manifest}\n\
         serde = {{ version = \"1\", features = [\"derive\"] }}\nserde_json = \"1\"\n\
         tokio = {{ version = \"1\", features = [\"rt\"] }}\n[workspace]\n"
    );
    let manifest = manifest.replace("PATH", &format!("path = {core:?}"));
    std::fs::write(root.join("Cargo.toml"), manifest).unwrap();
    std::fs::copy(format!("{core}/Cargo.lock"), root.join("Cargo.lock")).unwrap();
    let output = Command::new(env!("CARGO"))
        .args([verb, "--offline", "--keep-going", "--message-format=json"])
        .current_dir(&root)
        // One place for them all, so what they stand on is built once.
        .env("CARGO_TARGET_DIR", root.with_file_name("macros-target"))
        .output()
        .unwrap();
    let said = String::from_utf8(output.stdout).unwrap();
    let said = said.lines().map(|line| serde_json::from_str(line).unwrap());
    let said: Vec<Value> = said
        .filter(|said: &Value| said["reason"] == "compiler-message")
        .collect();
    let why = String::from_utf8_lossy(&output.stderr);
    let ran = output.status.success() || !said.is_empty();
    assert!(ran, "cargo {verb} did not come to the program: {why}");
    (output.status.success(), said)
}

/// The error each `//~` of a program expects, by its line.
fn expected(program: &str) -> Vec<(usize, &str)> {
    let lines = program.lines().enumerate();
    let marked = lines.filter_map(|(at, line)| Some((at + 1, line.split_once("//~")?.1.trim())));
    marked.collect()
}

/// Where a message points, in the program: out of every macro it came from.
fn line(message: &Value) -> usize {
    let spans = message["spans"].as_array().unwrap();
    let mut span = spans
        .iter()
        .find(|span| span["is_primary"] == true)
        .unwrap();
    while span["expansion"].is_object() && span["file_name"].as_str().unwrap().starts_with('/') {
        span = &span["expansion"]["span"];
    }
    usize::try_from(span["line_start"].as_u64().unwrap()).unwrap()
}

/// rustc writes a type's whole path or its name, as others are about.
fn plain(message: &str) -> String {
    message
        .replace("std::string::String", "String")
        .replace("corbits_core::document::", "")
}

/// What is said beside the place itself.
fn label(message: &Value) -> String {
    let mut spans = message["spans"].as_array().unwrap().iter();
    let label = spans.find(|span| span["is_primary"] == true);
    let label = label.and_then(|span| span["label"].as_str());
    label.map(|label| format!(" | {label}")).unwrap_or_default()
}

#[test]
#[ignore = "builds crates"]
fn a_document_is_refused_where_the_mistake_is() {
    const USES: &str = "#![allow(unused, dead_code)] \
         use corbits_core::{document::*, tool, DirectorName, Shaped}; \
         use serde::{Deserialize, Serialize}; use std::time::Duration; fn main() {} \
         const S: Duration = Duration::from_secs(1); \
         const EDITOR: DirectorName<Payment> = DirectorName::new(\"editor\"); \
         const WRONG: FunctionName<Turn<Payment>, String> = FunctionName::new(\"wrong\"); \
         #[derive(Serialize, Deserialize, Shaped)] struct Payment { number: String } \
         #[derive(Serialize, Deserialize, Shaped)] \
         struct Order { id: String, item: String, cents: u32, vip: bool } \
         #[derive(Serialize, Deserialize)] struct Plain { name: String } \
         #[doc = \"R.\"] #[tool] fn reserve(order: String, item: String) -> String { order } \
         #[doc = \"C.\"] #[tool] fn charge(order: String, cents: u32) -> Payment { todo!() } \
         #[doc = \"N.\"] #[tool] fn count(order: String) -> u32 { 5 } \
         #[doc = \"P.\"] #[tool] fn plain(order: String) -> Plain { todo!() }";
    refused(
        "refused-document",
        USES,
        include_str!("macros/refused_document.rs"),
    );
}

#[test]
#[ignore = "builds crates"]
fn the_macros_refuse_where_the_mistake_is() {
    const USES: &str = "#![allow(unused, dead_code)] \
         use corbits_core::{tool, Failure, Flow, Shaped, Tool, ToolName, ToolUse}; \
         use serde::{Deserialize, Serialize}; fn main() {}";
    refused("refused", USES, include_str!("macros/refused.rs"));
}

/// Builds each of the programs, and holds what is said to what it expects.
fn refused(name: &str, uses: &str, programs: &str) {
    let programs = programs.split("\n// --- ").skip(1);
    let programs: Vec<(&str, String)> = programs
        .map(|program| {
            // The uses are on the line of its name, so lines count from there.
            let (name, text) = program.split_once('\n').unwrap();
            (name, format!("{uses}\n{text}"))
        })
        .collect();
    let file = |at: usize| format!("src/bin/p{at:02}.rs");
    let programs_at = programs.iter().enumerate();
    let files: Vec<_> = programs_at
        .map(|(at, (_, text))| (file(at), text.clone()))
        .collect();
    let manifest = "edition = \"2021\"\n[dependencies]\ncorbits-core = { PATH }";
    let (_, said) = built(name, "check", manifest, &files);
    let mut wrong = Vec::new();
    for (at, (name, text)) in programs.iter().enumerate() {
        let said = said.iter().filter(|said| {
            let of = said["target"]["src_path"].as_str().unwrap();
            of.ends_with(&file(at)) && said["message"]["level"] == "error"
        });
        // The last are of no line: how many errors there were.
        let said = said.map(|said| &said["message"]);
        let said = said.filter(|said| said["spans"].as_array().is_some_and(|s| !s.is_empty()));
        let said: Vec<_> = said
            .map(|said| {
                (
                    line(said),
                    format!(
                        "{}{}",
                        plain(said["message"].as_str().unwrap()),
                        label(said)
                    ),
                )
            })
            .collect();
        println!("{name}");
        for (line, message) in &said {
            println!("  {line}: {message}");
        }
        let expected = expected(text);
        assert!(!expected.is_empty(), "{name} expects nothing");
        let is =
            |said: &(usize, String), of: &(usize, &str)| said.0 == of.0 && said.1.contains(of.1);
        let all = expected
            .iter()
            .all(|of| said.iter().any(|said| is(said, of)));
        let first = said
            .first()
            .is_some_and(|said| expected.iter().any(|of| is(said, of)));
        if !(all && first) {
            wrong.push(format!(
                "{name}\n  expected {expected:?}\n  was told {said:?}"
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
#[ignore = "builds crates"]
fn users_of_every_kind() {
    let user = include_str!("macros/user.rs");
    let renamed = user
        .replace("corbits_core", "durable")
        .replace("#[tool]", "#[tool(crate = \"durable\")]")
        .replace(
            "#[tool(needs_approval)]",
            "#[tool(needs_approval, crate = \"::durable\")]",
        )
        .replace(
            "Deserialize)]\n",
            "Deserialize)]\n#[shaped(crate = \"durable\")]\n",
        );
    let old = "edition = \"2021\"\n[dependencies]\ncorbits-core = { PATH }";
    let new = "edition = \"2024\"\n[dependencies]\ndurable = { PATH, package = \"corbits-core\" }";
    for (name, text, manifest) in [("user-2021", user, old), ("user-2024", &renamed, new)] {
        let files = [("src/lib.rs".to_string(), text.to_string())];
        let (well, said) = built(name, "clippy", manifest, &files);
        let said: Vec<_> = said
            .iter()
            .map(|said| &said["message"]["rendered"])
            .collect();
        assert!(well && said.is_empty(), "{name}: {said:#?}");
    }
}
