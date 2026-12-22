//! A node over the stores: its operations, and what a conversation does to
//! it and to its calls.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::faults::{is_fault, Faults, Faulty, UNFAILING};
use super::stores::Stores;
use super::Outcome;
use crate::blobs::store::BlobStore;
use crate::event::{Failure, Id, IsoTime, Name};
use crate::json::to_json;
use crate::node::drive::{random_id, Node, NodeError, Removal};
use crate::node::duties::StartDuty;
use crate::time::{instant_ms, Clock};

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

fn field<T: DeserializeOwned>(with: &Value, name: &str) -> Result<T, NodeError> {
    let read = serde_json::from_value(with[name].clone());
    read.map_err(|error| NodeError::Invalid(format!("{name}: {error}")))
}

/// An answer as `{ ok: true, ... }` or `{ ok: false, error }`.
fn shown(result: Result<Value, Failure>) -> Value {
    match result {
        Ok(mut fields) => {
            fields["ok"] = json!(true);
            fields
        }
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

fn code_of(error: &NodeError) -> &'static str {
    match error {
        NodeError::Aborted => "aborted",
        NodeError::Port(error) if is_fault(error) => "fault",
        NodeError::Port(_) | NodeError::Blobs(_) | NodeError::ChildTaken(_) => "port-error",
        NodeError::Closed(_) => "run-closed",
        NodeError::Invalid(_) => "invalid-request",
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
            Some(("faults", op)) => self.fault(op, &with).await,
            Some(("node", op)) => self.operate(op, with, stop).await,
            _ => Ok(None),
        };
        match answered {
            Ok(Some(answer)) => Outcome::Answer(answer),
            Ok(None) => Outcome::Unsupported(format!("no operation {operation} here")),
            Err(error) => Outcome::Refused(code_of(&error)),
        }
    }

    async fn fault(&self, op: &str, with: &Value) -> Result<Option<Value>, NodeError> {
        let call = with["call"].as_str().unwrap_or_default();
        let nth = with["nth"].as_u64().unwrap_or(1);
        let held = match op {
            "fail" if UNFAILING.contains(&call) => return Ok(None),
            "fail" => {
                self.faults.fail(call, nth);
                true
            }
            "hold" => {
                self.faults.hold(call, nth);
                true
            }
            "reached" => self.faults.reached(call).await,
            "go" => self.faults.go(call),
            "calls" => return Ok(Some(json!(self.faults.calls()))),
            _ => return Ok(None),
        };
        if held {
            Ok(Some(Value::Null))
        } else {
            Err(NodeError::Invalid(format!("no call {call} is held")))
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
            let settings = settings.map_err(|error| NodeError::Invalid(error.to_string()))?;
            let node = node_of(&self.stores, &self.faults, &self.clock, settings);
            *self.node.lock().expect("never poisoned") = node;
            return Ok(Some(Value::Null));
        }
        let node = self.node.lock().expect("never poisoned").clone();
        let principal: Option<String> = field(&with, "principal")?;
        let run_id = with["runId"].as_str().unwrap_or_default();
        let removal = match op {
            "erase-run" => Some(Removal::Values { principal }),
            "erase-values" => Some(Removal::Some {
                values: field(&with, "values")?,
                principal,
            }),
            "erase-unnamed" => Some(Removal::Unnamed),
            "delete-run" => Some(Removal::Run),
            _ => None,
        };
        if let Some(removal) = removal {
            let removed = node.remove(run_id, &removal, stop).await?;
            return Ok(Some(shown(removed.map(|()| json!({})))));
        }
        Ok(Some(match op {
            "start" => to_json(&node.start(&start_duty(with)?, stop).await?),
            "fork" => {
                let from = with["from"].as_str().unwrap_or_default();
                let through = with["through"].as_u64().unwrap_or(0);
                let forked = node
                    .fork(from, through, with["runId"].as_str(), stop)
                    .await?;
                shown(forked.map(|run_id| json!({ "runId": run_id })))
            }
            "push-input" => {
                let principal = with["principal"].as_str();
                let input = with["input"].clone();
                let pushed = node.push_input(run_id, input, principal, stop).await?;
                shown(pushed.map(|input| json!({ "input": input })))
            }
            "serve-duties" => {
                let now: Option<IsoTime> = field(&with, "now")?;
                let run_id = field(&with, "runId")?;
                let now = now.as_ref().map(instant_ms);
                to_json(&node.serve_duties(&run_id, now, stop).await?)
            }
            "settle" => to_json(&node.settle(&field(&with, "runId")?, stop).await?),
            _ => return Ok(None),
        }))
    }
}

fn start_duty(mut with: Value) -> Result<StartDuty, NodeError> {
    let run_id = field(&with, "runId")?;
    if let Some(with) = with.as_object_mut() {
        with.remove("runId");
    }
    let started = serde_json::from_value(with);
    Ok(StartDuty {
        run_id,
        started: started.map_err(|error| NodeError::Invalid(error.to_string()))?,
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
    let mut node = Node::new(
        Name::new("node").expect("a name"),
        faulty(&stores.log, faults),
        faulty(&stores.lease, faults),
        faulty(&stores.inbox, faults),
        Some(blobs).filter(|_| settings.blobs != Some(false)),
    );
    node.clock = match settings.now {
        Some(now) => Arc::new(move || now.clone()),
        None => clock.clone(),
    };
    let given = Mutex::new(settings.ids);
    node.ids = Arc::new(move || {
        let next = given.lock().expect("never poisoned").pop_front();
        next.unwrap_or_else(random_id)
    });
    if let Some(spill) = settings.spill {
        node.spill_over = spill.over;
    }
    if let Some(ttl_ms) = settings.lease_ttl_ms {
        node.lease_ttl_ms = ttl_ms;
    }
    node
}
