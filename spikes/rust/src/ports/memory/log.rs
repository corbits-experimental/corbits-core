//! Each run's log in memory, and the runs by when they last changed.

use std::collections::HashMap;
use std::num::NonZeroU64;
use std::sync::{Mutex, MutexGuard};

use async_trait::async_trait;

use super::index;
use crate::event::{Decision, Event, Id, NewEvent, Payload};
use crate::json::{jcs_bytes, to_json};
use crate::ports::log::{append_verdict, unstorable, LogFacts};
use crate::ports::{
    AppendRequest, AppendResult, LogStore, NodeLog, PortCall, PortError, ReadRequest, RunsPage,
};
use crate::wire_shapes as wire;

#[derive(Default)]
struct RunLog {
    events: Vec<Event>,
    seqs: HashMap<Id, u64>,
    lease: Option<u64>,
    /// Its place among the store's appends, when it has events.
    changed: u64,
    ended: bool,
}

impl RunLog {
    fn labels(&self) -> Option<&crate::event::text::Labels> {
        match &self.events.first()?.payload {
            Payload::Decision(Decision::RunStarted(started)) => started.labels.as_ref(),
            _ => None,
        }
    }

    fn has_labels(&self, asked: Option<&std::collections::BTreeMap<String, String>>) -> bool {
        let held = self.labels().map(to_json);
        let has = |(name, value): (&String, &String)| {
            let held = held.as_ref().and_then(|held| held[name].as_str());
            held == Some(value)
        };
        asked.is_none_or(|asked| asked.iter().all(has))
    }
}

#[derive(Default)]
struct Logs {
    runs: HashMap<Id, RunLog>,
    appends: u64,
}

#[derive(Default)]
pub struct MemoryLogStore(Mutex<Logs>);

impl MemoryLogStore {
    fn logs(&self) -> MutexGuard<'_, Logs> {
        self.0.lock().expect("the store is never poisoned")
    }

    /// Writes a request `parse_append` took, or says why not.
    pub fn write(&self, req: &wire::AppendRequest) -> AppendResult {
        let mut logs = self.logs();
        let facts = logs.runs.get(&req.run_id);
        let verdict = {
            let placed = |id: &str| facts.and_then(|log| log.seqs.get(id).copied());
            append_verdict(
                &LogFacts {
                    head: facts.map_or(0, |log| log.events.len() as u64),
                    current: facts.and_then(|log| log.lease),
                    placed: &placed,
                },
                req,
            )
        };
        if let Some(refused) = verdict {
            return refused;
        }
        logs.appends += u64::from(!req.events.is_empty());
        let changed = logs.appends;
        let log = logs.runs.entry(req.run_id.clone()).or_default();
        log.lease = Some(req.lease.get());
        for event in &req.events {
            let seq = log.events.len() as u64 + 1;
            log.seqs.insert(event.id.clone(), seq);
            log.ended |= matches!(&event.payload, Payload::Decision(made) if made.is_terminal());
            let event = event.clone();
            log.events.push(Event { seq, event });
            log.changed = changed;
        }
        let head = log.events.len() as u64;
        AppendResult::Ok { head, owed: false }
    }

    /// The events asked for, never none when there is one: `max_bytes` is
    /// the room for their JCS together.
    pub fn page(&self, req: &wire::ReadRequest) -> Vec<Event> {
        let logs = self.logs();
        let from = index(req.from_seq.map_or(0, |seq| seq.get() - 1));
        let limit = req.limit.map_or(usize::MAX, index);
        let events = logs.runs.get(&req.run_id).map(|log| log.events.iter());
        let events = events.into_iter().flatten().skip(from).take(limit);
        let mut left = req.max_bytes.map(NonZeroU64::get);
        let mut first = true;
        let fits = |event: &&Event| {
            let room = left.as_mut().is_none_or(|left| {
                let bytes = jcs_bytes(&to_json(*event)) as u64;
                let fits = bytes <= *left;
                *left = left.saturating_sub(bytes);
                fits
            });
            std::mem::take(&mut first) || room
        };
        events.take_while(fits).cloned().collect()
    }
}

fn check_events(run_id: &Id, events: &[NewEvent]) -> PortCall<()> {
    for event in events {
        if event.run_id != *run_id {
            let message = format!("an event names another run than {run_id}");
            return Err(PortError(message));
        }
        if let Some(why) = unstorable(&to_json(event)) {
            return Err(PortError(why));
        }
    }
    Ok(())
}

#[async_trait]
impl LogStore for MemoryLogStore {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        check_events(&req.run_id, &req.events)?;
        let lease = NonZeroU64::new(req.lease);
        let lease = lease.ok_or_else(|| PortError("a lease is numbered from 1".into()))?;
        Ok(self.write(&wire::AppendRequest {
            run_id: req.run_id,
            expected_seq: req.expected_seq,
            lease,
            events: req.events,
        }))
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        Ok(self.page(&wire::ReadRequest {
            run_id: req.run_id,
            from_seq: req.from_seq.and_then(NonZeroU64::new),
            limit: req.limit,
            max_bytes: None,
        }))
    }
}

#[async_trait]
impl NodeLog for MemoryLogStore {
    async fn head(&self, run_id: &Id) -> PortCall<u64> {
        let logs = self.logs();
        Ok(logs
            .runs
            .get(run_id)
            .map_or(0, |log| log.events.len() as u64))
    }

    async fn list_runs(&self, req: wire::ListRunsRequest) -> PortCall<RunsPage> {
        let from = req.cursor.as_ref().map(|cursor| cursor.parse::<u64>());
        let from = from
            .transpose()
            .map_err(|_| PortError("the cursor is none of this store's".into()))?;
        let newest = req.newest == Some(true);
        let asked = |log: &RunLog| {
            let after = from.is_none_or(|from| {
                if newest {
                    log.changed < from
                } else {
                    log.changed > from
                }
            });
            let live = req.live != Some(true) || !log.ended;
            after && live && log.has_labels(req.labels.as_ref())
        };
        let logs = self.logs();
        let runs = logs.runs.iter().filter(|(_, log)| log.changed > 0);
        let mut runs: Vec<(u64, &Id)> = runs
            .filter(|(_, log)| asked(log))
            .map(|(run_id, log)| (log.changed, run_id))
            .collect();
        runs.sort_unstable_by_key(|(changed, _)| *changed);
        if newest {
            runs.reverse();
        }
        runs.truncate(req.limit.map_or(usize::MAX, |limit| index(limit.get())));
        Ok(RunsPage {
            cursor: runs.last().map(|(changed, _)| changed.to_string()),
            run_ids: runs.into_iter().map(|(_, run_id)| run_id.clone()).collect(),
        })
    }

    async fn delete(&self, run_id: &Id) -> PortCall<()> {
        self.logs().runs.remove(run_id);
        Ok(())
    }
}
