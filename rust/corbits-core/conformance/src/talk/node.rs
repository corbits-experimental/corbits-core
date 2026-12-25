//! A node over the stores: its operations, and what a conversation does to
//! it and to its calls.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::faults::{is_fault, Faults, Faulty};
use super::outcome::Outcome;
use super::stores::Stores;
use crate::json::to_json;
use corbits_core::blobs::store::BlobStore;
use corbits_core::event::text::Principal;
use corbits_core::event::{Failure, Id, IsoTime, Name, ParseError};
use corbits_core::node::drive::{random_id, Node, NodeError, Removal};
use corbits_core::node::duties::StartDuty;
use corbits_core::time::Clock;

#[derive(Deserialize)]
struct Spill {
    over: usize,
}

/// What `node.configure` sets; what it leaves out is as it was at first.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    spill: Option<Spill>,
    lease_ttl_ms: Option<u64>,
    /// The next ids the node mints, before its own.
    #[serde(default)]
    ids: VecDeque<Id>,
    /// The node's own clock, stopped, whatever its stores' says.
    now: Option<IsoTime>,
    /// `false` for a node with no blob store.
    blobs: Option<bool>,
}

pub(super) struct World {
    pub stores: Stores,
    pub faults: Arc<Faults>,
    clock: Clock,
    node: Mutex<Node>,
}

pub(super) fn is_node_operation(operation: &str) -> bool {
    operation.starts_with("node.") || operation.starts_with("faults.")
}

/// A request a row made that no operation takes.
fn wrong(why: impl std::fmt::Display) -> NodeError {
    NodeError::Event(ParseError::Shape(why.to_string().into()))
}

fn field<T: DeserializeOwned>(with: &Value, name: &str) -> Result<T, NodeError> {
    let read = serde_json::from_value(with[name].clone());
    read.map_err(|error| wrong(format!("{name}: {error}")))
}

/// An answer as `{ ok: true, ... }` or `{ ok: false, error }`.
fn shown(result: Result<Value, NodeError>) -> Result<Value, NodeError> {
    match result {
        Ok(mut fields) => {
            fields["ok"] = json!(true);
            Ok(fields)
        }
        Err(NodeError::Refused(error)) => Ok(json!({ "ok": false, "error": error })),
        Err(error) => Err(error),
    }
}

fn code_of(error: &NodeError) -> &'static str {
    match error {
        NodeError::Aborted => "aborted",
        NodeError::Port(error) if is_fault(error) => "fault",
        NodeError::Closed(_) => "run-closed",
        NodeError::Event(_) | NodeError::NoBlobStore => "invalid-request",
        _ => "port-error",
    }
}

impl World {
    pub fn new(stores: Stores, clock: Clock) -> Self {
        let faults = Arc::new(Faults::default());
        let node = node_of(&stores, &faults, &clock, Settings::default());
        Self {
            stores,
            faults,
            clock,
            node: Mutex::new(node),
        }
    }

    pub async fn call(&self, operation: &str, with: Value, stop: &CancellationToken) -> Outcome {
        let answered = match operation.split_once('.') {
            Some(("faults", op)) => self.fault(op, &with, stop).await,
            Some(("node", op)) => self.operate(op, with, stop).await,
            _ => Ok(None),
        };
        match answered {
            Ok(Some(answer)) => Outcome::Answer(answer),
            Ok(None) => Outcome::Unsupported(format!("no operation {operation} here")),
            Err(error) => Outcome::Refused(code_of(&error)),
        }
    }

    async fn fault(
        &self,
        op: &str,
        with: &Value,
        stop: &CancellationToken,
    ) -> Result<Option<Value>, NodeError> {
        let call = with["call"].as_str().unwrap_or_default();
        let nth = with["nth"].as_u64().unwrap_or(1);
        let held = match op {
            "fail" => {
                self.faults.fail(call, nth);
                true
            }
            "hold" => {
                self.faults.hold(call, nth);
                true
            }
            "reached" => tokio::select! {
                biased;
                () = stop.cancelled() => return Err(NodeError::Aborted),
                reached = self.faults.reached(call) => reached,
            },
            "go" => self.faults.go(call),
            "calls" => return Ok(Some(json!(self.faults.calls()))),
            _ => return Ok(None),
        };
        if held {
            Ok(Some(Value::Null))
        } else {
            Err(wrong(format!("no call {call} is held")))
        }
    }

    async fn operate(
        &self,
        op: &str,
        with: Value,
        stop: &CancellationToken,
    ) -> Result<Option<Value>, NodeError> {
        if op == "configure" {
            let settings = serde_json::from_value(with);
            let settings = settings.map_err(wrong)?;
            let node = node_of(&self.stores, &self.faults, &self.clock, settings);
            *self.node.lock().expect("never poisoned") = node;
            return Ok(Some(Value::Null));
        }
        let node = self.node.lock().expect("never poisoned").clone();
        let principal: Option<Principal> = field(&with, "principal")?;
        // A run id that is none is refused as the operation refuses.
        let run_id = || -> Result<Id, NodeError> { asked_id(&with, "runId") };
        let removal = match op {
            "erase-run" => Some(Removal::Values {
                principal: principal.clone(),
            }),
            "erase-values" => Some(Removal::Named {
                values: field(&with, "values")?,
                principal: principal.clone(),
            }),
            "erase-unnamed" => Some(Removal::Unnamed),
            "delete-run" => Some(Removal::Run),
            _ => None,
        };
        if let Some(removal) = removal {
            let removed = match run_id() {
                Ok(run_id) => node.remove(&run_id, &removal, stop).await,
                Err(refused) => Err(refused),
            };
            return shown(removed.map(|()| json!({}))).map(Some);
        }
        Ok(Some(match op {
            "start" => to_json(&node.start_duty(&start_duty(with)?, stop).await?),
            "fork" => {
                let through = with["through"].as_u64().unwrap_or(0);
                let as_id = match with.get("runId") {
                    Some(_) => run_id().map(Some),
                    None => Ok(None),
                };
                let forked = match (asked_id(&with, "from"), as_id) {
                    (Ok(from), Ok(as_id)) => node.fork(&from, through, as_id.as_ref(), stop).await,
                    (Err(refused), _) | (_, Err(refused)) => Err(refused),
                };
                shown(forked.map(|run_id| json!({ "runId": run_id })))?
            }
            "push-input" => {
                let input = with["input"].clone();
                let pushed = match run_id() {
                    Ok(run_id) => {
                        node.push_input(&run_id, input, principal.as_ref(), stop)
                            .await
                    }
                    Err(refused) => Err(refused),
                };
                shown(pushed.map(|input| json!({ "input": input })))?
            }
            "serve-duties" => {
                let now: Option<IsoTime> = field(&with, "now")?;
                let run_id = field(&with, "runId")?;
                let served = node.serve_duties(&run_id, now.as_ref(), stop).await?;
                to_json(&served.duties)
            }
            "settle" => to_json(&node.settle(&field(&with, "runId")?, stop).await?),
            _ => return Ok(None),
        }))
    }
}

fn asked_id(with: &Value, name: &str) -> Result<Id, NodeError> {
    let id = with[name].as_str().unwrap_or_default();
    Id::new(id).map_err(|error| Failure::new("invalid-request", format!("run id: {error}")).into())
}

fn start_duty(mut with: Value) -> Result<StartDuty, NodeError> {
    let run_id = field(&with, "runId")?;
    if let Some(with) = with.as_object_mut() {
        with.shift_remove("runId");
    }
    let started = serde_json::from_value(with);
    Ok(StartDuty {
        run_id,
        started: started.map_err(wrong)?,
    })
}

fn node_of(stores: &Stores, faults: &Arc<Faults>, clock: &Clock, settings: Settings) -> Node {
    fn faulty<S>(store: &Arc<S>, faults: &Arc<Faults>) -> Arc<Faulty<S>> {
        Arc::new(Faulty {
            store: store.clone(),
            faults: faults.clone(),
        })
    }
    let blobs: Arc<dyn BlobStore> = faulty(&stores.blobs, faults);
    let node = Node::new(
        Name::new("node").expect("a name"),
        faulty(&stores.log, faults),
        faulty(&stores.lease, faults),
        faulty(&stores.inbox, faults),
        Some(blobs).filter(|_| settings.blobs != Some(false)),
    );
    let clock = match settings.now {
        Some(now) => Arc::new(move || now.clone()),
        None => clock.clone(),
    };
    let given = Mutex::new(settings.ids);
    let ids = move || {
        let next = given.lock().expect("never poisoned").pop_front();
        next.unwrap_or_else(random_id)
    };
    let mut node = node.with_clock(clock).with_ids(Arc::new(ids));
    if let Some(spill) = settings.spill {
        node = node.spill_over(spill.over);
    }
    if let Some(ttl_ms) = settings.lease_ttl_ms {
        node = node.with_lease_ttl(Duration::from_millis(ttl_ms));
    }
    node
}
