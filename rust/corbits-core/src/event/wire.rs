//! Events as JSON: `parseEvent`, and writing an event back as it was read.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};

use super::issues::{self, Issue, Issues};
use super::kind::{classify, Class, KindOf};
use super::number::{from_one, read_integers, write_doubles};
use super::port::{Issued, Op, PortResult, Recorded};
use super::shapes::{Blobs, Proof, Sigs};
use super::text::{Id, InputId, IsoTime, LocalName, ModuleName, NonEmpty, Principal};
use crate::json::object;

use super::{
    Actor, Answer, Call, Decision, Event, Input, Intent, KernelAnswer, ModuleDecision, ModuleInput,
    NewEvent, Outcome, Payload, FORMAT,
};

/// Why a value is not an event, by the refusals of the parse rows.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[non_exhaustive]
pub enum ParseError {
    /// The Failure `unsupported-format` (§8.2): the event is of a format
    /// this reader does not know, or says none.
    #[error("{}format {v}, and this reader reads up to {FORMAT}", at_seq(*seq))]
    UnsupportedFormat {
        /// The event's place in its log, when it says one.
        seq: Option<u64>,
        /// The format it says it is of, `null` when it says none.
        v: Value,
    },
    /// A kind that is no kernel kind and not spelled as a module's (§3.8).
    #[error("kind {0} is neither a kernel kind nor of the module grammar")]
    UnknownKind(String),
    /// Anything else: a key, a value or a shape the format does not take.
    #[error(transparent)]
    Shape(#[from] Issues),
}

fn at_seq(seq: Option<u64>) -> String {
    seq.map_or_else(String::new, |seq| format!("seq {seq}: "))
}

impl From<&str> for ParseError {
    fn from(why: &str) -> Self {
        ParseError::Shape(why.into())
    }
}

impl From<String> for ParseError {
    fn from(why: String) -> Self {
        ParseError::Shape(why.into())
    }
}

impl From<Issue> for ParseError {
    fn from(issue: Issue) -> Self {
        ParseError::Shape(issue.into())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireEvent {
    v: u64,
    run_id: Id,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "seq"
    )]
    seq: Option<u64>,
    id: Id,
    at: IsoTime,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    causation_id: Option<Id>,
    actor: Actor,
    kind: String,
    data: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prev: Option<NonEmpty>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proof: Option<Proof>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blobs: Option<Blobs>,
}

/// A seq: a log's events are counted from 1.
fn seq<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u64>, D::Error> {
    from_one(deserializer).map(|seq| Some(seq.get()))
}

/// `parseEvent`: an event as the log holds it, `seq` and all.
///
/// # Errors
///
/// For an event of another format than [`FORMAT`], of a kind there is none
/// of, nested deeper than [`MAX_DEPTH`], or not of its kind's shape.
/// [`event_issues`] names every problem, and this the first.
pub fn parse_event(value: Value) -> Result<Event, ParseError> {
    match parse_envelope(value)? {
        (Some(seq), event) => Ok(Event { seq, event }),
        (None, _) => Err(Issue::new("seq", issues::IssueKind::Missing).into()),
    }
}

/// `parseNewEvent`: an event before the store assigns `seq`.
///
/// # Errors
///
/// As [`parse_event`], and for an event that has a `seq`.
pub fn parse_new_event(value: Value) -> Result<NewEvent, ParseError> {
    match parse_envelope(value)? {
        (None, event) => Ok(event),
        (Some(_), _) => Err("seq must be removed: the store assigns it".into()),
    }
}

fn parse_envelope(mut value: Value) -> Result<(Option<u64>, NewEvent), ParseError> {
    check_event(&value)?;
    read_integers(&mut value);
    let data = take_data(&mut value);
    let wire: WireEvent = issues::read(&value)?;
    writes_back(&value, &wire)?;
    let said = said(&wire.kind, &data).filter(|_| wire.blobs.is_none());
    let said = super::Said(said.cloned().map(std::sync::Arc::new));
    let payload = read_payload(&wire.kind, data)?;
    check_causation(&payload, wire.causation_id.is_some())?;
    let event = NewEvent {
        v: wire.v,
        run_id: wire.run_id,
        id: wire.id,
        at: wire.at,
        causation_id: wire.causation_id,
        actor: wire.actor,
        payload,
        prev: wire.prev,
        proof: wire.proof,
        blobs: wire.blobs,
        said,
    };
    Ok((wire.seq, event))
}

/// The part of an answer from outside that a step completes with.
fn said<'a>(kind: &str, data: &'a Value) -> Option<&'a Value> {
    let at = match kind {
        "input.answer" => "/answer/content",
        "outcome.tools.run" => "/result/output/result/content",
        "outcome.messaging.send" => "/result/output",
        _ => return None,
    };
    data.pointer(at)
        .filter(|said| said.is_object() || said.is_array())
}

/// What is judged before an event's shape, in the order every reader judges
/// it: how deep it nests, its format, its kind.
fn check_event(value: &Value) -> Result<(), ParseError> {
    check_depth(value, 1)?;
    check_format(value)?;
    match value["kind"].as_str() {
        Some(kind) if classify(kind) == KindOf::Unknown => {
            Err(ParseError::UnknownKind(kind.into()))
        }
        _ => Ok(()),
    }
}

/// The value's `data`, a `null` left in its place so the keys beside it are
/// read without it.
fn take_data(value: &mut Value) -> Value {
    value.get_mut("data").map(Value::take).unwrap_or_default()
}

/// Every problem of a value that is not an event, one line each, or none:
/// the envelope's keys are each read apart, so one wrong hides no other. A
/// value nested too deep, of another format or of an unknown kind is refused
/// for that alone.
pub fn event_issues(value: &Value) -> Vec<String> {
    if let Err(error) = check_event(value) {
        return vec![error.to_string()];
    }
    let mut envelope = value.clone();
    read_integers(&mut envelope);
    let data = take_data(&mut envelope);
    let mut issues = envelope_issues(&envelope);
    if let (Some(kind), Some(_)) = (envelope["kind"].as_str(), envelope.get("data")) {
        let is_caused = envelope.get("causationId").is_some();
        let read = read_payload(kind, data);
        if let Err(error) = read.and_then(|payload| check_causation(&payload, is_caused)) {
            match error {
                ParseError::Shape(found) => issues.extend(found.lines()),
                error => issues.push(error.to_string()),
            }
        }
    }
    if issues.is_empty() {
        let error = parse_event(value.clone()).err();
        issues.extend(error.map(|error| error.to_string()));
    }
    issues
}

/// The problems of an event's keys, `data` aside: each key is read alone
/// beside stand-ins that are right, so its issue is its own.
fn envelope_issues(envelope: &Value) -> Vec<String> {
    let right = json!({
        "v": FORMAT, "runId": "r", "seq": 1, "id": "e", "at": "1970-01-01T00:00:00.000Z",
        "actor": { "executorId": "x", "lease": 1 }, "kind": "checkpoint", "data": null,
    });
    let mut issues = Vec::new();
    for key in right.as_object().into_iter().flat_map(|right| right.keys()) {
        if envelope.get(key).is_none() {
            issues.push(format!("{key} is required"));
        }
    }
    for (key, held) in envelope.as_object().into_iter().flatten() {
        let mut alone = right.clone();
        alone[key.as_str()] = held.clone();
        let read = issues::read::<WireEvent>(&alone);
        if let Err(found) = read.and_then(|read| writes_back(&alone, &read)) {
            issues.extend(found.lines());
        }
    }
    issues
}

/// `data` read as the data of `kind`, its integers read already. Once the
/// strict reading has refused every integer the format types past the safe
/// range, a number where the format takes any value is the nearest double,
/// written as `JSON.stringify` writes it (§2.1, scenario
/// `payload-numbers-are-doubles`).
fn read_payload(kind: &str, mut data: Value) -> Result<Payload, ParseError> {
    let payload = parse_payload(kind, &data)?;
    writes_back(&data, &data_of(&payload)).map_err(|issues| issues.under("data"))?;
    if write_doubles(&mut data) {
        return parse_payload(kind, &data);
    }
    Ok(payload)
}

impl Payload {
    /// Reads `data` as the data of an event of `kind`, as strictly as the
    /// format is: what it takes, [`parse_event`] takes in an event.
    ///
    /// # Errors
    ///
    /// For a kind of neither the kernel nor the module grammar, and for data
    /// that is not of the kind's shape or nests too deep for an event.
    pub fn parse(kind: &str, mut data: Value) -> Result<Self, ParseError> {
        check_depth(&data, 2)?;
        read_integers(&mut data);
        read_payload(kind, data)
    }
}

/// An event of another format than this reader's, or of none, is refused
/// before its shape is read (§8.2).
fn check_format(value: &Value) -> Result<(), ParseError> {
    let Value::Object(event) = value else {
        return Err("an event is an object".into());
    };
    match event.get("v") {
        #[allow(clippy::cast_precision_loss, reason = "a small constant")]
        Some(v) if v.as_f64() == Some(FORMAT as f64) => Ok(()),
        v => Err(ParseError::UnsupportedFormat {
            seq: event.get("seq").and_then(Value::as_u64),
            v: v.cloned().unwrap_or_default(),
        }),
    }
}

/// `run.started`, the node's `values.erased`, intents and inputs take no
/// `causationId`; an outcome names its intent (§2.1). A decision's is the
/// validator's to require.
fn check_causation(payload: &Payload, caused: bool) -> Result<(), ParseError> {
    let takes_none = matches!(
        payload,
        Payload::Decision(Decision::RunStarted(_) | Decision::ValuesErased(_))
            | Payload::Intent(_)
            | Payload::Input(_)
            | Payload::ModuleInput(_)
    );
    if takes_none && caused {
        return Err(format!("{} takes no causationId", payload.kind()).into());
    }
    if matches!(payload, Payload::Outcome(_)) && !caused {
        return Err("an outcome names its intent as its causationId".into());
    }
    Ok(())
}

/// Checks the typed reading took `read` for what it is. Each value the
/// format takes has one spelling, so such an event writes back exactly as
/// it was read; serde is more lenient than the format, taking a `null` for
/// an absent key and an array for a struct, and those do not write back.
pub(crate) fn writes_back(read: &Value, written: &impl Serialize) -> Result<(), Issues> {
    let written = serde_json::to_value(written).map_err(|error| Issues::from(error.to_string()))?;
    same(read, &written)
}

/// Refuses the first place where what was written is not what was read. Two
/// spellings of one double are one number. The place is named on the way
/// out, since a path spelled for every value would cost a long key's length
/// for each value under it.
fn same(read: &Value, written: &Value) -> Result<(), Issues> {
    let not_of_its_shape = || Err("is not of its shape".into());
    match (read, written) {
        (Value::Number(read), Value::Number(written)) if read.as_f64() == written.as_f64() => {
            Ok(())
        }
        (Value::Array(read), Value::Array(written)) if read.len() == written.len() => {
            let mut items = read.iter().zip(written).enumerate();
            items.try_for_each(|(i, (read, written))| {
                same(read, written).map_err(|issues| issues.under(&format!("[{i}]")))
            })
        }
        (Value::Object(read), Value::Object(written)) => {
            for (key, value) in read {
                let kept = match written.get(key) {
                    Some(written) => same(value, written),
                    None if value.is_null() => Err("must not be null".into()),
                    None => not_of_its_shape(),
                };
                kept.map_err(|issues| issues.under(key))?;
            }
            if read.len() == written.len() {
                Ok(())
            } else {
                not_of_its_shape()
            }
        }
        _ if read == written => Ok(()),
        _ => not_of_its_shape(),
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WireInput {
    kind: String,
    data: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blobs: Option<Blobs>,
}

/// An input read whole.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub struct ParsedInput {
    /// A `Payload::Input` or a `Payload::ModuleInput`.
    pub payload: Payload,
    /// The values of the input that are in the run's blobs.
    pub blobs: Option<Blobs>,
}

/// `parseNewInput`: the `{ kind, data, blobs? }` of an input. An
/// `input.refused` is the executor's record and nothing anyone pushes.
///
/// # Errors
///
/// For a kind that is no input's or is `input.refused`, and for a value
/// nested deeper than [`MAX_DEPTH`] or not of its kind's shape.
pub fn parse_new_input(mut value: Value) -> Result<ParsedInput, ParseError> {
    check_depth(&value, 1)?;
    let kind = value.get("kind").and_then(Value::as_str);
    match kind.map(|kind| (kind, classify(kind))) {
        Some(("input.refused", _)) => return Err("input.refused is never pushed".into()),
        Some((kind, KindOf::Unknown)) => return Err(ParseError::UnknownKind(kind.into())),
        _ => {}
    }
    read_integers(&mut value);
    let data = take_data(&mut value);
    let wire: WireInput = issues::read(&value)?;
    writes_back(&value, &wire)?;
    let payload = read_payload(&wire.kind, data)?;
    if payload.class() != Class::Input {
        return Err(format!("kind {} is not an input", wire.kind).into());
    }
    Ok(ParsedInput {
        payload,
        blobs: wire.blobs,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireIntent {
    intent_id: Id,
    #[serde(default)]
    key: Option<NonEmpty>,
    input: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireOutcome {
    intent_id: Id,
    result: PortResult<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireModuleDecision {
    data: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireModuleInput {
    input_id: InputId,
    #[serde(default)]
    principal: Option<Principal>,
    #[serde(default)]
    sigs: Option<Sigs>,
    data: Value,
}

fn data<T: DeserializeOwned>(value: &Value) -> Result<T, ParseError> {
    issues::read(value).map_err(shape("data"))
}

/// The issues of the value at `what`, the path within the event.
fn shape(what: &'static str) -> impl Fn(Issues) -> ParseError {
    move |issues| ParseError::Shape(issues.under(what))
}

fn parse_payload(kind: &str, value: &Value) -> Result<Payload, ParseError> {
    match classify(kind) {
        KindOf::Kernel(Class::Decision) => Decision::from_data(kind, value)
            .expect("classify read a kernel decision")
            .map(Payload::Decision)
            .map_err(shape("data")),
        KindOf::Kernel(Class::Input) => Input::from_data(kind, value)
            .expect("classify read a kernel input")
            .map(Payload::Input)
            .map_err(shape("data")),
        KindOf::Kernel(Class::Intent) => {
            let wire: WireIntent = data(value)?;
            if wire.key.is_some() {
                return Err(Issue::new("data.key", issues::IssueKind::Unknown).into());
            }
            let issued =
                Issued::from_json(kernel_op(kind), &wire.input).map_err(shape("data.input"))?;
            Ok(Payload::Intent(Intent {
                intent_id: wire.intent_id,
                call: Call::Kernel(issued),
            }))
        }
        KindOf::Kernel(Class::Outcome) => {
            let op = kernel_op(kind);
            let wire: WireOutcome = data(value)?;
            let answer = match wire.result {
                PortResult::Ok(output) => KernelAnswer::ok(
                    Recorded::from_json(op, &output).map_err(shape("data.result.output"))?,
                ),
                PortResult::Err(failure) => KernelAnswer::failed(op, failure),
            };
            Ok(Payload::Outcome(Outcome {
                intent_id: wire.intent_id,
                answer: Answer::Kernel(answer),
            }))
        }
        KindOf::Module {
            class,
            module,
            name,
        } => {
            let module = ModuleName::new(module).expect("classify read a module's name");
            let name = LocalName::new(name).expect("classify read a local name");
            module_payload(class, module, name, value)
        }
        KindOf::Unknown => Err(ParseError::UnknownKind(kind.into())),
    }
}

fn module_payload(
    class: Class,
    module: ModuleName,
    name: LocalName,
    value: &Value,
) -> Result<Payload, ParseError> {
    Ok(match class {
        Class::Decision => {
            let wire: WireModuleDecision = data(value)?;
            Payload::ModuleDecision(ModuleDecision {
                module,
                name,
                data: wire.data,
            })
        }
        Class::Intent => {
            let wire: WireIntent = data(value)?;
            Payload::Intent(Intent {
                intent_id: wire.intent_id,
                call: Call::Module {
                    module,
                    op: name,
                    key: wire.key,
                    input: wire.input,
                },
            })
        }
        Class::Outcome => {
            let wire: WireOutcome = data(value)?;
            Payload::Outcome(Outcome {
                intent_id: wire.intent_id,
                answer: Answer::Module {
                    module,
                    op: name,
                    result: wire.result,
                },
            })
        }
        Class::Input => {
            let wire: WireModuleInput = data(value)?;
            Payload::ModuleInput(ModuleInput {
                module,
                name,
                input_id: wire.input_id,
                principal: wire.principal,
                sigs: wire.sigs,
                data: wire.data,
            })
        }
    })
}

/// The op of a kernel intent's or outcome's kind, which `classify` read.
fn kernel_op(kind: &str) -> Op {
    let (_, name) = kind
        .split_once('.')
        .expect("a kernel op's kind has a class");
    Op::parse(name).expect("classify read a kernel op")
}

fn data_of(payload: &Payload) -> Value {
    match payload {
        Payload::Decision(decision) => decision.data(),
        Payload::Input(input) => input.data(),
        Payload::Intent(Intent { intent_id, call }) => match call {
            Call::Kernel(issued) => json!({ "intentId": intent_id, "input": issued.to_json() }),
            Call::Module { key, input, .. } => object([
                ("intentId", Some(json!(intent_id))),
                ("key", key.as_ref().map(|key| json!(key))),
                ("input", Some(input.clone())),
            ]),
        },
        Payload::Outcome(Outcome { intent_id, answer }) => {
            let result = match answer {
                Answer::Kernel(answer) => match answer.result().as_ref() {
                    Ok(recorded) => json!({ "ok": true, "output": recorded.to_json() }),
                    Err(failure) => json!({ "ok": false, "error": failure }),
                },
                Answer::Module { result, .. } => json!(result),
            };
            json!({ "intentId": intent_id, "result": result })
        }
        Payload::ModuleDecision(decision) => json!({ "data": decision.data }),
        Payload::ModuleInput(input) => object([
            ("inputId", Some(json!(input.input_id))),
            ("principal", input.principal.as_ref().map(|p| json!(p))),
            ("sigs", input.sigs.as_ref().map(|s| json!(s))),
            ("data", Some(input.data.clone())),
        ]),
    }
}

fn to_wire(seq: Option<u64>, event: &NewEvent) -> WireEvent {
    WireEvent {
        v: event.v,
        run_id: event.run_id.clone(),
        seq,
        id: event.id.clone(),
        at: event.at.clone(),
        causation_id: event.causation_id.clone(),
        actor: event.actor.clone(),
        kind: event.payload.kind().into_owned(),
        data: data_of(&event.payload),
        prev: event.prev.clone(),
        proof: event.proof.clone(),
        blobs: event.blobs.clone(),
    }
}

impl Serialize for NewEvent {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        to_wire(None, self).serialize(serializer)
    }
}

impl Serialize for Event {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        to_wire(Some(self.seq), &self.event).serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Event {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        parse_event(Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

impl<'de> Deserialize<'de> for NewEvent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        parse_new_event(Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// The deepest an event nests, arrays and objects along one path, the event
/// itself counted (§2.1).
pub const MAX_DEPTH: usize = 64;

/// Refuses `value`, which stands at level `depth`, when it nests past
/// [`MAX_DEPTH`]. Measured with a stack of its own, so no value however deep
/// is walked by recursion.
fn check_depth(value: &Value, depth: usize) -> Result<(), ParseError> {
    let mut stack = vec![(value, depth)];
    while let Some((at, depth)) = stack.pop() {
        if depth > MAX_DEPTH && (at.is_object() || at.is_array()) {
            return Err(format!("nests deeper than {MAX_DEPTH} arrays and objects").into());
        }
        match at {
            Value::Object(map) => stack.extend(map.values().map(|inner| (inner, depth + 1))),
            Value::Array(items) => stack.extend(items.iter().map(|inner| (inner, depth + 1))),
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ports::AppendRequest;
    use crate::wire_shapes::closed;

    fn checkpoint() -> Value {
        json!({
            "v": 1, "runId": "r", "seq": 1, "id": "e", "at": "2026-11-24T10:00:00.000Z",
            "actor": { "executorId": "x", "lease": 1 }, "causationId": "c",
            "kind": "checkpoint", "data": { "message": "m" },
        })
    }

    /// `checkpoint()` with each key given its value.
    fn with<const N: usize>(keys: [(&str, Value); N]) -> Value {
        let mut event = checkpoint();
        for (key, value) in keys {
            event[key] = value;
        }
        event
    }

    #[test]
    fn an_error_names_the_key_it_is_of() {
        let first_path = |event: Value| match parse_event(event) {
            Err(ParseError::Shape(issues)) => issues.iter().next().unwrap().path().to_string(),
            other => panic!("{other:?}"),
        };
        assert_eq!(first_path(with([("prev", Value::Null)])), "prev");
        assert_eq!(first_path(with([("actor", json!(["x", 1]))])), "actor");
        assert_eq!(first_path(with([("data", json!({}))])), "data.message");
        assert_eq!(first_path(with([("data", json!(["m"]))])), "data");
        assert_eq!(first_path(with([("blobs", json!([]))])), "blobs");
    }

    #[test]
    fn a_kind_no_reader_knows_is_said_before_its_shape() {
        let event = with([("kind", "nothing".into()), ("actor", Value::Null)]);
        let error = parse_event(event.clone()).unwrap_err();
        assert_eq!(error, ParseError::UnknownKind("nothing".into()));
        assert_eq!(event_issues(&event), [error.to_string()]);
    }

    #[test]
    fn issues_are_each_a_line() {
        assert!(event_issues(&checkpoint()).is_empty());
        let mut event = with([
            ("at", "now".into()),
            ("prev", Value::Null),
            ("data", json!({})),
            ("extra", 1.into()),
        ]);
        event.as_object_mut().unwrap().shift_remove("runId");
        let issues = event_issues(&event);
        for key in ["at", "prev", "data.message", "extra", "runId"] {
            let named = issues.iter().filter(|issue| issue.starts_with(key));
            assert_eq!(named.count(), 1, "{key} in {issues:?}");
        }
        assert_eq!(issues.len(), 5, "{issues:?}");
    }

    #[test]
    fn a_request_holds_events_whose_free_numbers_are_past_the_safe_ones() {
        let mut event = checkpoint();
        event.as_object_mut().unwrap().shift_remove("seq");
        event["kind"] = "acme:noted".into();
        event["data"] = json!({ "data": { "n": 9_007_199_254_740_993_u64, "x": 1e300 } });
        let request = json!({ "runId": "r", "expectedSeq": 0, "lease": 1, "events": [event] });
        let read = closed::<AppendRequest>(request).unwrap();
        let Payload::ModuleDecision(noted) = &read.events[0].payload else {
            panic!("a module's decision");
        };
        assert_eq!(noted.data["n"].as_f64(), Some(9_007_199_254_740_992.0));
    }

    #[test]
    fn an_event_built_from_its_parts_is_read_back() {
        let id = |id: &str| Id::new(id).unwrap();
        let actor = Actor {
            executor_id: super::super::Name::new("x").unwrap(),
            lease: std::num::NonZeroU64::MIN,
        };
        let at = IsoTime::new("2026-11-24T10:00:00.000Z").unwrap();
        let answer = KernelAnswer::failed(Op::ToolsRun, crate::event::Failure::new("no", "no"));
        let payload = Payload::Outcome(Outcome {
            intent_id: id("i"),
            answer: Answer::Kernel(answer),
        });
        let mut event = NewEvent::new(id("r"), id("e"), at, actor, payload);
        event.causation_id = Some(id("i"));
        let written = serde_json::to_value(&event).unwrap();
        assert_eq!(written["kind"], "outcome.tools.run");
        assert_eq!(parse_new_event(written), Ok(event));
    }

    #[test]
    fn a_payload_read_alone_nests_as_deep_as_one_in_an_event() {
        let nested = |levels: usize| {
            let deep = (0..levels).fold(Value::Null, |inner, _| json!([inner]));
            json!({ "data": deep })
        };
        // The event and its `data` are two of the levels.
        for (levels, is_taken) in [(MAX_DEPTH - 2, true), (MAX_DEPTH - 1, false)] {
            let data = nested(levels);
            let event = with([("kind", "acme:noted".into()), ("data", data.clone())]);
            assert_eq!(parse_event(event).is_ok(), is_taken, "{levels} in an event");
            assert_eq!(
                Payload::parse("acme:noted", data).is_ok(),
                is_taken,
                "{levels}"
            );
        }
    }

    #[test]
    fn a_long_key_costs_no_more_for_what_is_under_it() {
        let reading = |key: &str| {
            let mut held = serde_json::Map::new();
            held.insert(key.into(), vec![0; 200_000].into());
            let data = json!({ "data": held });
            let event = with([("kind", "acme:noted".into()), ("data", data)]);
            let start = std::time::Instant::now();
            assert!(parse_event(event).is_ok());
            start.elapsed()
        };
        let (short, long) = (reading("k"), reading(&"k".repeat(2_000_000)));
        assert!(
            long < short * 10,
            "{long:?}, and {short:?} under a short key"
        );
    }
}
