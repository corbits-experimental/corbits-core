//! A director decided with and judged as the executor does it, over no port.

use std::sync::Arc;

use serde_json::{json, Value};

use super::batch::{Batch, Draft, Envelope};
use super::cycle::{conclude, is_cancel, resolved, stop_sidecars, unsigned};
use super::{Executor, ExecutorError, ExecutorOptions};
use crate::director::{self, decided, in_vain, Cause, Command, Director};
use crate::event::classed::{InputEvent, IntentEvent, OutcomeEvent};
use crate::event::Decision;
use crate::event::{
    Event, Failure, Id, Input, IsoTime, Issued, Name, NewInput, Payload, PortResult,
};
use crate::ports::memory::{MemoryInbox, MemoryLease, MemoryLogStore};
use crate::state::RunState;
use crate::time::Clock;
use crate::workflow::undo_tool;

/// The id of every [`TestRun`](crate::testing::TestRun), which is what its children's begin with.
pub(crate) const RUN: &str = "test-run";

pub(crate) struct Rehearsal {
    executor: Executor,
    director: Arc<dyn Director>,
    /// The tools a runtime would be given beside those of the director.
    beside: Vec<String>,
    pub state: RunState,
    pub events: Vec<Event>,
    /// What was decided last, and the arm that took what it was decided on.
    pub commands: Vec<Command>,
    pub told: String,
}

/// Runs what a director's author wrote in a tokio runtime, as every runtime
/// of ours does: some futures ask whether they are in one, and go otherwise
/// where they are not. The one there is does.
fn in_tokio<T>(theirs: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current().is_ok() {
        return theirs();
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build();
    runtime
        .expect("a runtime of one thread, which takes nothing of the system")
        .block_on(async { theirs() })
}

impl Rehearsal {
    pub fn new(director: Arc<dyn Director>, beside: Vec<String>, clock: Clock) -> Self {
        let mut options = ExecutorOptions::new(
            Name::new("test").expect("a name"),
            Arc::new(MemoryLogStore::default()),
            Arc::new(MemoryLease::default()),
            Arc::new(MemoryInbox::default()),
        );
        let minted = std::sync::atomic::AtomicU64::new(1);
        options.ids = Arc::new(move || {
            let n = minted.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Id::new(format!("e{n}")).expect("a letter and digits")
        });
        options.clock = clock;
        Self {
            executor: Executor::new(options),
            director,
            beside,
            state: RunState::default(),
            events: Vec::new(),
            commands: Vec::new(),
            told: String::new(),
        }
    }

    pub fn start(&mut self, started: Value, at: IsoTime) -> Result<(), String> {
        self.batch(|batch, director| {
            let event = batch
                .add(Draft::new("run.started", started))
                .map_err(said)?;
            let event = event.map_err(|why| why.message().to_string())?;
            let resolved = resolved(director.director_ref(), director.hash(), director.modules());
            batch.must(resolved.caused_by(&event.id)).map_err(said)?;
            Ok(Some((Cause::Started { at }, event)))
        })
    }

    /// The run is given an input. An executor records why it refuses one, and
    /// goes on: here the test that brings it is wrong.
    pub fn input(&mut self, input: &NewInput) -> Result<(), String> {
        self.batch(|batch, _| {
            let taken = batch.stage_input(input, input.as_value()).map_err(said)?;
            let Some(event) = taken else {
                return Ok(None);
            };
            let input = InputEvent::new(unsigned(event.clone()));
            let input = input.ok_or("no input event")?;
            let cause = Cause::Input {
                event: Box::new(input),
            };
            Ok(Some((cause, event)))
        })
    }

    pub fn outcome(
        &mut self,
        intent: &IntentEvent,
        result: &PortResult<Value>,
    ) -> Result<(), String> {
        let data = json!({ "intentId": intent.intent().intent_id, "result": result });
        let kind = format!("outcome.{}", intent.intent().call.name());
        self.batch(|batch, _| {
            let event = batch.add(Draft::new(kind, data).caused_by(&intent.id));
            let event = event.map_err(said)?;
            let event = event.map_err(|why| why.message().to_string())?;
            // Recorded, and decided on by nobody.
            if batch.state().is_terminal() {
                return Ok(None);
            }
            let outcome = OutcomeEvent::new(event.clone()).ok_or("no outcome event")?;
            let cause = Cause::Outcome {
                event: Box::new(outcome),
                intent: Box::new(intent.clone()),
            };
            Ok(Some((cause, event)))
        })
    }

    fn batch(
        &mut self,
        cause: impl FnOnce(&mut Batch, &dyn Director) -> Result<Option<(Cause, Event)>, String>,
    ) -> Result<(), String> {
        let director = self.director.clone();
        let envelope = Envelope {
            executor: &self.executor,
            run_id: Id::new(RUN).expect("an id"),
            lease: 1,
            modules: director.modules().to_vec(),
        };
        let mut batch = Batch::new(&self.state, &envelope);
        if let Some((cause, event)) = cause(&mut batch, director.as_ref())? {
            let decide = || {
                let answer = director.decide(batch.state(), &cause);
                decided(director.as_ref(), &cause, answer)
            };
            let (answer, again) = in_tokio(|| (decide(), decide()));
            if let Some(differ) = differ(&answer, &again) {
                return Err(format!(
                    "director {} is not deterministic: asked twice about {}, {differ}. It may \
                     depend on its state and its cause alone: no clock but the time of the \
                     cause, no random number, nothing it counts, no order of a HashMap",
                    director.director_ref(),
                    cause.kind(),
                ));
            }
            self.told = director::Draft::new(batch.state(), &cause).on().arm();
            self.commands = answer.clone().unwrap_or_default();
            if let Some(why) = in_vain(director.as_ref(), &self.commands) {
                return Err(why);
            }
            if let Some(why) = left_out(director.as_ref(), &self.beside, &self.commands) {
                return Err(why);
            }
            let cancel = is_cancel(&cause);
            let unsaid = conclude(&mut batch, director.as_ref(), cancel, &event.id, answer);
            if let Some(why) = unsaid.map_err(said)? {
                return Err(format!(
                    "the run is cancelled whatever its director makes of it, and what went \
                     wrong is told to nobody: {why}"
                ));
            }
            stop_sidecars(&mut batch).map_err(said)?;
        }
        let Some(ready) = batch.ready() else {
            return Ok(());
        };
        let last = ready.events.last().map(|event| &event.payload);
        if let Some(Payload::Input(Input::Refused(refused))) = last {
            return Err(format!("{}: {}", refused.code, refused.message));
        }
        let from = self.state.head + 1;
        let events = (from..).zip(ready.events);
        self.events
            .extend(events.map(|(seq, event)| Event { seq, event }));
        self.state = ready.after;
        Ok(())
    }
}

/// How two answers to one cause differ, at the first command that does.
fn differ(
    first: &Result<Vec<Command>, Failure>,
    again: &Result<Vec<Command>, Failure>,
) -> Option<String> {
    if first == again {
        return None;
    }
    let (Ok(first), Ok(again)) = (first, again) else {
        let answer = |of: &Result<Vec<Command>, Failure>| match of {
            Ok(commands) => format!("decided {} commands", commands.len()),
            Err(why) => format!("failed {why}"),
        };
        return Some(format!("it {}, then {}", answer(first), answer(again)));
    };
    let at = first.iter().zip(again).take_while(|(a, b)| a == b).count();
    let command = |of: &[Command]| {
        of.get(at)
            .map_or("nothing more".into(), |c| c.to_json().to_string())
    };
    Some(format!(
        "it decided {}, then {}",
        command(first),
        command(again)
    ))
}

/// A tool the director calls and nobody carries: the call would fail in a
/// runtime, and only there.
fn left_out(director: &dyn Director, beside: &[String], commands: &[Command]) -> Option<String> {
    let carried = director.tools().iter().map(|tool| &tool.definition().name);
    let carried: Vec<&String> = carried.chain(beside).collect();
    let mut called = commands.iter().filter_map(|command| match command {
        Command::Issue {
            input: Issued::ToolsRun(asked),
            ..
        } => Some(&asked.call.name),
        _ => None,
    });
    let undone_by = |command: &Command| match command {
        Command::Append(Decision::StepStarted(step)) => undo_tool(&step.step_id, &step.input),
        _ => None,
    };
    let mut undos = commands.iter().filter_map(undone_by);
    if let Some(left) = undos.find(|name| !carried.contains(&name)) {
        return Some(format!(
            "director {} begins a step whose undo calls tool {left}, which it was not given: \
             add .tool(..), or list it in tools(). When the runtime is given it, by .tools(..), \
             begin the test with TestRun::start_beside",
            director.director_ref()
        ));
    }
    let left = called.find(|name| !carried.contains(name))?;
    Some(format!(
        "director {} calls tool {left}, which it was not given: add .tool(..), or list it in \
         tools(). When the runtime is given it, by .tools(..), begin the test with \
         TestRun::start_beside",
        director.director_ref()
    ))
}

#[allow(
    clippy::needless_pass_by_value,
    reason = "it is what map_err hands over"
)]
fn said(error: ExecutorError) -> String {
    match std::error::Error::source(&error) {
        Some(source) => format!("{error}: {source}"),
        None => error.to_string(),
    }
}
