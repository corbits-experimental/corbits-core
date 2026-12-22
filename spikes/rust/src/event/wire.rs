//! Events as JSON: `parseEvent`, and writing an event back as it was read.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};

use super::issues::{self, Issues};
use super::kind::{classify, Class, KindOf};
use super::number::{read_integers, write_doubles};
use super::port::{Issued, Op, PortResult, Recorded};
use super::shapes::{BlobEntry, Proof, Sigs};
use super::text::{Id, InputId, IsoTime, NonEmpty, Principal};
use crate::json::object;

use super::{
    Actor, Answer, Call, Decision, Event, Input, Intent, ModuleDecision, ModuleInput, NewEvent,
    Outcome, Payload, FORMAT,
};

/// Why a value is not an event, by the refusals of the parse rows.
#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    /// The Failure `unsupported-format` (§8.2).
    #[error("seq {seq}: format {v}, and this reader reads up to {FORMAT}")]
    UnsupportedFormat { seq: String, v: Value },
    /// A kind that is no kernel kind and not spelled as a module's (§3.8).
    #[error("kind {0} is neither a kernel kind nor of the module grammar")]
    UnknownKind(String),
    /// Anything else: a key, a value or a shape the format does not take.
    #[error("{0}")]
    Shape(String),
}

impl ParseError {
    fn shape(error: impl std::fmt::Display) -> Self {
        ParseError::Shape(error.to_string())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireEvent {
    v: u64,
    run_id: Id,
    #[serde(default, skip_serializing_if = "Option::is_none")]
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
    blobs: Option<Vec<BlobEntry>>,
}

/// `parseEvent`: an event as the log holds it, `seq` and all.
pub fn parse_event(value: Value) -> Result<Event, ParseError> {
    match parse_envelope(value)? {
        (Some(seq), event) if seq >= 1 => Ok(Event { seq, event }),
        _ => Err(ParseError::Shape(
            "seq must be an integer of at least 1".into(),
        )),
    }
}

/// Every problem of a value that is not an event, one line each, or none:
/// the envelope's keys are each read apart, so one wrong hides no other.
pub fn event_issues(value: &Value) -> Vec<String> {
    let Err(error) = parse_event(value.clone()) else {
        return Vec::new();
    };
    let (ParseError::Shape(_), Value::Object(fields)) = (&error, value) else {
        return vec![error.to_string()];
    };
    let mut plain = value.clone();
    read_integers(&mut plain);
    let mut issues = Vec::new();
    // Each key alone beside stand-ins that are right, so its issue is its own.
    let right = json!({
        "v": FORMAT, "runId": "r", "seq": 1, "id": "e", "at": "1970-01-01T00:00:00.000Z",
        "actor": { "executorId": "x", "lease": 1 }, "kind": "checkpoint", "data": {},
    });
    let keys = right.as_object().into_iter().flat_map(|right| right.keys());
    for key in keys.filter(|key| !fields.contains_key(*key)) {
        issues.push(format!("{key} is required"));
    }
    for (key, held) in plain.as_object().into_iter().flatten() {
        let mut alone = right.clone();
        alone[key.as_str()] = held.clone();
        if let Err(found) = issues::read::<WireEvent>(alone) {
            issues.extend(found.lines());
        }
    }
    if let (Some(kind), Some(data)) = (
        fields.get("kind").and_then(Value::as_str),
        plain.get("data"),
    ) {
        if let Err(ParseError::Shape(found)) = parse_payload(kind, data.clone()) {
            issues.push(found);
        }
    }
    if issues.is_empty() {
        issues.push(error.to_string());
    }
    issues
}

/// An event before the store assigns `seq`.
pub fn parse_new_event(value: Value) -> Result<NewEvent, ParseError> {
    match parse_envelope(value)? {
        (None, event) => Ok(event),
        (Some(_), _) => Err(ParseError::Shape(
            "seq must be removed: the store assigns it".into(),
        )),
    }
}

fn parse_envelope(mut value: Value) -> Result<(Option<u64>, NewEvent), ParseError> {
    if nests_too_deep(&value) {
        return Err(ParseError::Shape(format!(
            "nests deeper than {MAX_DEPTH} arrays and objects"
        )));
    }
    read_integers(&mut value);
    check_format(&value)?;
    let read = value.clone();
    let wire: WireEvent = serde_json::from_value(value).map_err(ParseError::shape)?;
    if wire.blobs.as_ref().is_some_and(Vec::is_empty) {
        return Err(ParseError::Shape(
            "blobs must hold at least one entry".into(),
        ));
    }
    let payload = parse_payload(&wire.kind, wire.data.clone())?;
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
    };
    writes_back(&read, &to_wire(wire.seq, &event))?;
    let payload = as_doubles(&wire.kind, wire.data)?;
    Ok((wire.seq, NewEvent { payload, ..event }))
}

/// `data` read again once the strict reading has refused every integer the
/// format types past the safe range: a number where the format takes any
/// value is the nearest double, written as `JSON.stringify` writes it
/// (§2.1, scenario `payload-numbers-are-doubles`).
fn as_doubles(kind: &str, mut data: Value) -> Result<Payload, ParseError> {
    write_doubles(&mut data);
    parse_payload(kind, data)
}

/// An event of another format than this reader's, or of none, is refused
/// before its shape is read (§8.2).
fn check_format(value: &Value) -> Result<(), ParseError> {
    let Value::Object(event) = value else {
        return Err(ParseError::Shape("an event is an object".into()));
    };
    match event.get("v") {
        Some(v) if *v == json!(FORMAT) => Ok(()),
        v => Err(ParseError::UnsupportedFormat {
            seq: event
                .get("seq")
                .map_or_else(|| "?".into(), Value::to_string),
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
        return Err(ParseError::Shape(format!(
            "{} takes no causationId",
            payload.kind()
        )));
    }
    if matches!(payload, Payload::Outcome(_)) && !caused {
        return Err(ParseError::Shape(
            "an outcome names its intent as its causationId".into(),
        ));
    }
    Ok(())
}

/// Checks the typed reading took `read` for what it is. Each value the
/// format takes has one spelling, so such an event writes back exactly as
/// it was read; serde is more lenient than the format, taking a `null` for
/// an absent key and an array for a struct, and those do not write back.
pub(crate) fn writes_back(read: &Value, written: &impl Serialize) -> Result<(), ParseError> {
    let written = serde_json::to_value(written).expect("an event is always JSON");
    if written == *read {
        Ok(())
    } else {
        Err(ParseError::Shape(
            "a key is null or a value is not of its shape".into(),
        ))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WireInput {
    kind: String,
    data: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    blobs: Option<Vec<BlobEntry>>,
}

/// `parseNewInput`: the `{ kind, data }` of an input, its payload. An
/// `input.refused` is the executor's record and nothing anyone pushes.
pub fn parse_new_input(mut value: Value) -> Result<Payload, ParseError> {
    if nests_too_deep(&value) {
        return Err(ParseError::Shape(format!(
            "nests deeper than {MAX_DEPTH} arrays and objects"
        )));
    }
    if value["kind"] == "input.refused" {
        return Err(ParseError::Shape("input.refused is never pushed".into()));
    }
    read_integers(&mut value);
    let read = value.clone();
    let wire: WireInput = serde_json::from_value(value).map_err(ParseError::shape)?;
    if wire.blobs.as_ref().is_some_and(Vec::is_empty) {
        return Err(ParseError::Shape(
            "blobs must hold at least one entry".into(),
        ));
    }
    let payload = parse_payload(&wire.kind, wire.data.clone())?;
    if payload.class() != Class::Input {
        return Err(ParseError::Shape(format!(
            "kind {} is not an input",
            wire.kind
        )));
    }
    let written = WireInput {
        kind: wire.kind.clone(),
        data: data_of(&payload),
        blobs: wire.blobs,
    };
    writes_back(&read, &written)?;
    as_doubles(&wire.kind, wire.data)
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

fn data<T: DeserializeOwned>(value: Value) -> Result<T, ParseError> {
    issues::read(value).map_err(shape("data"))
}

/// The issues of the value at `what`, the path within the event.
fn shape(what: &'static str) -> impl Fn(Issues) -> ParseError {
    move |issues| ParseError::Shape(issues.under(what).to_string())
}

fn parse_payload(kind: &str, value: Value) -> Result<Payload, ParseError> {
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
                return Err(ParseError::Shape("data: key must be removed".into()));
            }
            let issued =
                Issued::from_json(kernel_op(kind), wire.input).map_err(shape("data.input"))?;
            Ok(Payload::Intent(Intent {
                intent_id: wire.intent_id,
                call: Call::Kernel(issued),
            }))
        }
        KindOf::Kernel(Class::Outcome) => {
            let op = kernel_op(kind);
            let wire: WireOutcome = data(value)?;
            let result = match wire.result {
                PortResult::Ok(output) => PortResult::Ok(
                    Recorded::from_json(op, output).map_err(shape("data.result.output"))?,
                ),
                PortResult::Err(failure) => PortResult::Err(failure),
            };
            Ok(Payload::Outcome(Outcome {
                intent_id: wire.intent_id,
                op: op.name().into(),
                answer: Answer::Kernel(result),
            }))
        }
        KindOf::Module {
            class,
            module,
            name,
        } => module_payload(class, module.into(), name.into(), value),
        KindOf::Unknown => Err(ParseError::UnknownKind(kind.into())),
    }
}

fn module_payload(
    class: Class,
    module: String,
    name: String,
    value: Value,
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
                op: format!("{module}:{name}"),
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

pub(super) fn kind_of(payload: &Payload) -> String {
    match payload {
        Payload::Decision(decision) => decision.kind().into(),
        Payload::Input(input) => input.kind().into(),
        Payload::Intent(intent) => format!("intent.{}", intent.call.name()),
        Payload::Outcome(outcome) => format!("outcome.{}", outcome.op),
        Payload::ModuleDecision(d) => format!("{}:{}", d.module, d.name),
        Payload::ModuleInput(i) => format!("input.{}:{}", i.module, i.name),
    }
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
        Payload::Outcome(Outcome {
            intent_id, answer, ..
        }) => {
            let result = match answer {
                Answer::Kernel(result) => serde_json::to_value(result.clone().map(|r| r.to_json())),
                Answer::Module { result, .. } => serde_json::to_value(result),
            };
            json!({ "intentId": intent_id, "result": result.expect("a protocol shape is always JSON") })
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
        kind: kind_of(&event.payload),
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

/// Measured with a stack of its own, so no value however deep is walked by
/// recursion.
fn nests_too_deep(value: &Value) -> bool {
    let mut stack = vec![(value, 1)];
    while let Some((at, depth)) = stack.pop() {
        let inner: Vec<&Value> = match at {
            Value::Object(map) => map.values().collect(),
            Value::Array(items) => items.iter().collect(),
            _ => continue,
        };
        if depth > MAX_DEPTH {
            return true;
        }
        stack.extend(inner.into_iter().map(|v| (v, depth + 1)));
    }
    false
}
