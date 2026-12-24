//! The functions of the runs a workflow decided last, each where it stood
//! once its decision was made. Run on from there, a function need not be run
//! again from its start at every decision, which costs a run the square of
//! its steps. The same events are written either way, so what is kept saves
//! time and nothing else, and may be dropped at any moment.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use super::known::{Known, Left};
use super::replay::Running;
use super::spot::locked;
use crate::event::Id;
use crate::state::RunState;

/// How many runs a workflow keeps the function of: the last it decided.
const MOST: usize = 64;
/// How long one is kept that is not heard of: its run may have moved to
/// another process, and never comes back.
const IDLE: Duration = Duration::from_secs(300);
/// How often those are looked for.
const EVERY: Duration = Duration::from_secs(30);

/// What is kept of a run.
pub(super) struct Kept {
    pub known: Known,
    pub left: Left,
    /// None once the function is over, and its steps are being undone.
    pub function: Option<Running>,
}

#[derive(Default)]
pub(super) struct Keeper {
    runs: Mutex<Runs>,
}

#[derive(Default)]
struct Runs {
    held: HashMap<Id, (Instant, Kept)>,
    /// The sweeper looks here.
    is_swept: bool,
}

impl Keeper {
    /// What is kept of the run whose state is `state`, unless anything has
    /// come between. It is kept no longer: a decision that fails leaves
    /// nothing half run behind.
    pub fn take(&self, state: &RunState) -> Option<Kept> {
        let run_id = state.status.run_id.as_ref()?;
        let kept = locked(&self.runs).held.remove(run_id);
        // Dropped here, and with it code of the author's, if it is.
        let (_, kept) = kept?;
        kept.left.is_followed_by(state).then_some(kept)
    }

    pub fn put(self: &Arc<Self>, run_id: Id, kept: Kept) {
        // There is no clock there, nor a thread to look for what is left.
        if cfg!(target_family = "wasm") {
            return;
        }
        let mut runs = locked(&self.runs);
        let now = Instant::now();
        let before = runs.held.insert(run_id, (now, kept));
        let is_full = runs.held.len() > MOST;
        let oldest = runs.held.iter().min_by_key(|(_, (at, _))| *at);
        let oldest = oldest.filter(|_| is_full).map(|(run_id, _)| run_id.clone());
        let oldest = oldest.and_then(|run_id| runs.held.remove(&run_id));
        let is_swept = std::mem::replace(&mut runs.is_swept, true);
        drop(runs);
        // What is dropped is code of the author's: with nothing locked.
        drop((before, oldest));
        if !is_swept && !sweeper::looks_at(self) {
            self.forget();
        }
    }

    /// Drops all there is.
    pub fn forget(&self) {
        self.keep_since(None);
    }

    /// Drops what was not heard of since then, or all there is. `false` where
    /// nothing is left, and nobody need look here again.
    fn keep_since(&self, then: Option<Instant>) -> bool {
        let mut runs = locked(&self.runs);
        let held = std::mem::take(&mut runs.held);
        let is_new = |at: Instant| then.is_some_and(|then| at >= then);
        let (held, old): (HashMap<_, _>, HashMap<_, _>) =
            held.into_iter().partition(|(_, (at, _))| is_new(*at));
        runs.held = held;
        runs.is_swept = !runs.held.is_empty();
        let is_swept = runs.is_swept;
        drop(runs);
        drop(old);
        is_swept
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        locked(&self.runs).held.len()
    }
}

/// One thread for all the workflows of a process, there only while one of
/// them keeps something. It keeps none of them.
mod sweeper {
    use super::{locked, Arc, Instant, Keeper, Mutex, Weak, EVERY, IDLE};

    #[derive(Default)]
    struct Sweeper {
        keepers: Vec<Weak<Keeper>>,
        is_there: bool,
    }

    static SWEEPER: Mutex<Sweeper> = Mutex::new(Sweeper {
        keepers: Vec::new(),
        is_there: false,
    });

    /// `false` where no thread could be started.
    pub fn looks_at(keeper: &Arc<Keeper>) -> bool {
        let mut sweeper = locked(&SWEEPER);
        if !sweeper.is_there {
            let thread = std::thread::Builder::new().name("corbits-kept".into());
            sweeper.is_there = thread.spawn(sweep).is_ok();
        }
        if sweeper.is_there {
            sweeper.keepers.push(Arc::downgrade(keeper));
        }
        sweeper.is_there
    }

    fn sweep() {
        loop {
            std::thread::sleep(EVERY);
            let keepers = std::mem::take(&mut locked(&SWEEPER).keepers);
            let then = Instant::now().checked_sub(IDLE);
            let is_kept = |keeper: &Weak<Keeper>| {
                let keeper = keeper.upgrade();
                keeper.is_some_and(|keeper| then.is_none() || keeper.keep_since(then))
            };
            let keepers: Vec<_> = keepers.into_iter().filter(is_kept).collect();
            let mut sweeper = locked(&SWEEPER);
            sweeper.keepers.extend(keepers);
            if sweeper.keepers.is_empty() {
                sweeper.is_there = false;
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::{Arc, Duration, Instant, MOST};
    use crate::testing::TestRun;
    use crate::{Failure, Flow, LocalRuntime, RunStatus, Workflow};

    /// One whose functions each hold the mark while they are there. It says
    /// what a message told it, or panics.
    fn waits(mark: &Arc<()>) -> Workflow {
        let mark = mark.clone();
        let waits = move |flow: Flow, (): ()| {
            let mark = mark.clone();
            async move {
                let mark = mark;
                let said = flow.message().await?;
                assert_ne!(said, "panic", "as it is told");
                drop(mark);
                match said.as_str() {
                    "fail" => Err(Failure::new("over", "as it is told")),
                    _ => Ok(said),
                }
            }
        };
        Workflow::new("t", "1", waits)
    }

    /// What holds the mark beside the workflow and whoever asks.
    fn functions(mark: &Arc<()>) -> usize {
        Arc::strong_count(mark) - 2
    }

    #[test]
    fn a_run_that_ends_leaves_nothing() {
        for said in ["done", "fail", "panic"] {
            let mark = Arc::default();
            let workflow = waits(&mark);
            let mut run = TestRun::start(workflow.clone(), ());
            assert_eq!((workflow.keeper.len(), functions(&mark)), (1, 1));
            run.send(said);
            assert_ne!(run.report().status, RunStatus::Running, "{said}");
            assert_eq!((workflow.keeper.len(), functions(&mark)), (0, 0), "{said}");
        }
        for stop in [TestRun::cancel, TestRun::stop] {
            let mark = Arc::default();
            let workflow = waits(&mark);
            let mut run = TestRun::start(workflow.clone(), ());
            stop(&mut run, "enough");
            assert_ne!(run.report().status, RunStatus::Running);
            assert_eq!((workflow.keeper.len(), functions(&mark)), (0, 0));
        }
    }

    #[test]
    fn a_run_not_heard_of_for_long_is_not_kept_and_goes_on() {
        let mark = Arc::default();
        let workflow = waits(&mark);
        let began = Instant::now();
        let mut run = TestRun::start(workflow.clone(), ());
        assert!(workflow.keeper.keep_since(Some(began)), "it is new");
        assert_eq!(functions(&mark), 1);
        assert!(!workflow.keeper.keep_since(Some(Instant::now())));
        assert_eq!((workflow.keeper.len(), functions(&mark)), (0, 0));
        run.send("done");
        assert_eq!(run.output(), Ok("done".to_string()));
    }

    #[tokio::test]
    async fn no_more_than_so_many_are_kept_and_none_past_its_runtime() {
        let mark = Arc::default();
        let workflow = waits(&mark);
        let runtime = LocalRuntime::builder().build().unwrap();
        let mut runs = Vec::new();
        for _ in 0..MOST + 10 {
            let run = runtime.start(&workflow, ()).await.unwrap();
            run.settled().await.unwrap();
            runs.push(run);
        }
        assert_eq!((workflow.keeper.len(), functions(&mark)), (MOST, MOST));
        // The first is kept no longer, and goes on all the same.
        runs[0].send("done").await.unwrap();
        assert_eq!(runs[0].output::<String>().await.unwrap(), "done");
        runtime.shutdown().await;
        drop((runs, runtime));
        // Its tasks are over a moment later.
        for _ in 0..100 {
            if workflow.keeper.len() > 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        assert_eq!((workflow.keeper.len(), functions(&mark)), (0, 0));
    }

    #[test]
    fn a_parked_run_keeps_no_function() {
        let is_other = Arc::new(AtomicBool::new(false));
        let other = is_other.clone();
        let changes = move |flow: Flow, (): ()| {
            let is_other = other.load(Ordering::SeqCst);
            async move {
                if is_other {
                    flow.now().await;
                }
                flow.message().await
            }
        };
        let workflow = Workflow::new("t", "1", changes);
        let mut run = TestRun::start(workflow.clone(), ());
        is_other.store(true, Ordering::SeqCst);
        workflow.keeper.forget();
        run.send("hello");
        assert_eq!(run.report().gates.len(), 1);
        assert_eq!(workflow.keeper.len(), 0);
    }
}
