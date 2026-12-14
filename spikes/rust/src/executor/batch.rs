//! Turning a cause and a director's commands into one atomic batch (§2.2, §5).

use super::Stamp;
use crate::director::{Cause, Command, Director, DirectorError};
use crate::event::decision::{DirectorResolved, RunCancelled, RunCompleted, RunFailed};
use crate::event::port::StopInput;
use crate::event::text::Name;
use crate::event::{Call, Decision, Event, Failure, Id, Input, Intent, Issued, NewEvent, Payload};
use crate::fnv::fnv1a64;
use crate::state::views::SidecarStatus;
use crate::state::{reduce, RunState};
use crate::transition::validate_transition;

/// A batch being built: the events so far, and the run's state with them
/// folded in, so each command is judged against what comes before it.
pub(super) struct Batch<'a> {
    pub stamp: &'a Stamp<'a>,
    pub director: &'a dyn Director,
    pub state: RunState,
    /// A changed director, recorded before anything decided under it (§3.1).
    pub resolve: bool,
    pub events: Vec<NewEvent>,
}

impl Batch<'_> {
    /// The events of one batch: the cause's event, if it has one, and what
    /// the director decided on it. Commands that cannot be carried out fail
    /// the run in their place, except on a cancel, which wins.
    pub fn build(
        mut self,
        cause_event: Option<NewEvent>,
        cause: &Cause,
        cause_id: &Id,
    ) -> Vec<NewEvent> {
        if let Some(event) = cause_event {
            self.push(event);
        }
        // `decide` sees the change of director it decides under, and the
        // change stays whatever it returns (§3.1).
        if self.resolve {
            self.resolution(cause_id);
        }
        let (resolved, at_resolution) = (self.events.len(), self.state.clone());
        let cancel = matches!(cause, Cause::Input { event } if matches!(event.payload, Payload::Input(Input::Cancel(_))));
        let decided = self
            .director
            .decide(&self.state, cause)
            .map_err(|error| refusal(self.director, cause, error));
        let staged = decided.and_then(|commands| self.stage(commands, cause_id, cancel));
        if let Err(failure) = staged {
            self.events.truncate(resolved);
            self.state = at_resolution;
            let end = if cancel {
                Decision::RunCancelled(RunCancelled {})
            } else {
                Decision::RunFailed(RunFailed { error: failure })
            };
            self.decide(end, cause_id);
        }
        self.stop_sidecars();
        self.events
    }

    /// The batch a sole executor appends for a run whose director it holds
    /// at no version: `run.failed`, caused by `run.started` (§5.1 step 2).
    pub fn unresolved(mut self, started_id: &Id) -> Vec<NewEvent> {
        if self.resolve {
            self.resolution(started_id);
        }
        let reference = self.director.director_ref();
        let error = Failure::new(
            "director-not-found",
            format!("no version of director {reference} is held by the node's only executor"),
        );
        self.decide(Decision::RunFailed(RunFailed { error }), started_id);
        self.stop_sidecars();
        self.events
    }

    fn stage(
        &mut self,
        commands: Vec<Command>,
        cause_id: &Id,
        cancel: bool,
    ) -> Result<(), Failure> {
        // A cancel ignores every command but its appends, which are checked
        // as any decision's (§3.6).
        let commands: Vec<Command> = if cancel {
            (commands.into_iter())
                .filter(|c| matches!(c, Command::Append(_)))
                .collect()
        } else {
            commands
        };
        check_commands(&commands)?;
        for command in commands {
            let (payload, causation) = match command {
                Command::Append(decision) => (Payload::Decision(decision), Some(cause_id.clone())),
                Command::Issue { input, intent_id } => {
                    let intent = Intent {
                        intent_id: intent_id.unwrap_or_else(|| self.stamp.mint()),
                        call: Call::Kernel(input),
                    };
                    (Payload::Intent(intent), None)
                }
                Command::Complete { output } => (
                    Payload::Decision(Decision::RunCompleted(RunCompleted { output })),
                    Some(cause_id.clone()),
                ),
                Command::Fail { error } => (
                    Payload::Decision(Decision::RunFailed(RunFailed { error })),
                    Some(cause_id.clone()),
                ),
            };
            let event = self.stamp.event(payload, causation);
            validate_transition(&self.state, &self.as_logged(&event))
                .map_err(|refusal| refusal.failure())?;
            self.push(event);
        }
        if cancel {
            self.decide(Decision::RunCancelled(RunCancelled {}), cause_id);
        }
        Ok(())
    }

    /// Records the director deciding, with the cause it first decides on.
    fn resolution(&mut self, cause_id: &Id) {
        let resolved = DirectorResolved {
            director_ref: Name::new(self.director.director_ref())
                .expect("a director's ref is a name (§1)"),
            director_hash: self.director.hash().to_string(),
            modules: None,
        };
        self.decide(Decision::DirectorResolved(resolved), cause_id);
    }

    /// The batch that ends a run ends with a stop of each live sidecar (§3.1).
    fn stop_sidecars(&mut self) {
        let ends = (self.events.iter())
            .any(|e| matches!(&e.payload, Payload::Decision(d) if d.is_terminal()));
        if !ends {
            return;
        }
        let live: Vec<Id> = (self.state.isolation.iter())
            .filter(|s| s.status == SidecarStatus::Live)
            .map(|s| s.sidecar_id.clone())
            .collect();
        for sidecar_id in live {
            let intent = Intent {
                intent_id: Id::new(format!("stop-{}", fnv1a64(&sidecar_id)))
                    .expect("stop- and a hash make an id"),
                call: Call::Kernel(Issued::IsolationStop(StopInput { sidecar_id })),
            };
            self.push(self.stamp.event(Payload::Intent(intent), None));
        }
    }

    fn decide(&mut self, decision: Decision, cause_id: &Id) {
        let event = self
            .stamp
            .event(Payload::Decision(decision), Some(cause_id.clone()));
        self.push(event);
    }

    fn as_logged(&self, event: &NewEvent) -> Event {
        Event {
            seq: self.state.head + 1,
            event: event.clone(),
        }
    }

    fn push(&mut self, event: NewEvent) {
        let logged = self.as_logged(&event);
        reduce(&mut self.state, &logged);
        self.events.push(event);
    }
}

/// The failure a `decide` that gave no commands ends its run with.
fn refusal(director: &dyn Director, cause: &Cause, error: DirectorError) -> Failure {
    match error {
        DirectorError::Threw(thrown) => Failure::new(
            "director-error",
            format!(
                "director {} threw on {}: {thrown}",
                director.director_ref(),
                cause.describe()
            ),
        ),
        DirectorError::Commands(invalid) => Failure::new("invalid-commands", invalid.to_string()),
    }
}

/// `checkCommands`: why a list is refused before anything is staged.
fn check_commands(commands: &[Command]) -> Result<(), Failure> {
    let ends = (commands.iter())
        .filter(|c| matches!(c, Command::Complete { .. } | Command::Fail { .. }))
        .count();
    if ends > 1 {
        return Err(Failure::new(
            "invalid-commands",
            format!("{ends} complete or fail commands: at most one"),
        ));
    }
    // The node alone fails a run no executor served (§3.1).
    let node_code = commands.iter().find_map(|command| match command {
        Command::Fail { error } => error
            .code
            .as_deref()
            .filter(|code| matches!(*code, "schedule-to-start-exceeded" | "unserved-after-start")),
        _ => None,
    });
    if let Some(code) = node_code {
        return Err(Failure::new(
            "invalid-commands",
            format!("fail with code {code}, which the node gives"),
        ));
    }
    let executors = commands.iter().find_map(|command| match command {
        Command::Append(decision @ (Decision::RunStarted(_) | Decision::DirectorResolved(_))) => {
            Some(decision)
        }
        Command::Append(decision) if decision.is_terminal() => Some(decision),
        _ => None,
    });
    match executors {
        Some(decision) => Err(Failure::new(
            "invalid-commands",
            format!("append of {}, which the executor appends", decision.kind()),
        )),
        None => Ok(()),
    }
}
