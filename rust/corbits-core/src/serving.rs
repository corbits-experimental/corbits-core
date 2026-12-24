//! The directors a runtime or a worker serves, more of them as it is told.

use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::director::{Director, Directors, Resolver};
use crate::served::{BuildError, Modules, Served};

type Several = Vec<Arc<dyn Director>>;

#[derive(Default)]
struct Versions {
    current: Several,
    previous: Several,
    /// These, and every director they may spawn.
    resolved: Directors,
    /// How often one was held that was not before.
    learned: u64,
}

impl Versions {
    /// Those held for new runs and those kept, once `director` and all it has
    /// `reached` are held for new ones.
    fn with(&self, director: &Arc<dyn Director>, reached: &Directors) -> (Several, Several) {
        let replaced = |d: &Arc<dyn Director>| {
            let mut reached = reached.current();
            d.director_ref() == director.director_ref()
                || reached.any(|r| r.director_ref() == d.director_ref() && r.hash() != d.hash())
        };
        let (mut previous, mut current): (Vec<_>, Vec<_>) =
            self.current.iter().cloned().partition(replaced);
        previous.extend(self.previous.iter().cloned());
        previous.retain(|d| !same(d, director));
        current.push(director.clone());
        (current, previous)
    }

    /// Puts these in the place of those held, or changes nothing.
    fn replace(&mut self, current: Several, previous: Several) -> Result<(), BuildError> {
        self.resolved = Directors::new(current.clone())?.with_previous(previous.clone())?;
        (self.current, self.previous) = (current, previous);
        Ok(())
    }
}

/// Whether two are one version of one director.
fn same(one: &Arc<dyn Director>, other: &Arc<dyn Director>) -> bool {
    is(one, other.director_ref(), other.hash())
}

fn is(director: &Arc<dyn Director>, reference: &str, hash: &str) -> bool {
    director.director_ref() == reference && director.hash() == hash
}

/// The directors held, which every decision looks up anew.
pub(crate) struct Held {
    versions: Mutex<Versions>,
    modules: Modules,
}

impl Drop for Held {
    /// Their author may hold the directors for longer.
    fn drop(&mut self) {
        let versions = self.versions.get_mut();
        let versions = versions.unwrap_or_else(PoisonError::into_inner);
        let held = versions
            .resolved
            .current()
            .chain(versions.resolved.previous());
        for director in held {
            director.forget_runs();
        }
    }
}

impl Held {
    /// Those a builder was given, once each can be served.
    pub fn of(served: &Served) -> Result<Self, BuildError> {
        let versions = Versions {
            resolved: served.directors()?,
            current: served.current.clone(),
            previous: served.previous.clone(),
            learned: 0,
        };
        Ok(Self {
            versions: Mutex::new(versions),
            modules: served.modules(),
        })
    }

    fn versions(&self) -> MutexGuard<'_, Versions> {
        self.versions.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `director` and all it may spawn, once something serves what they call.
    fn checked(&self, director: &Arc<dyn Director>) -> Result<Directors, BuildError> {
        let reached = Directors::new(vec![director.clone()])?;
        for one in reached.current() {
            self.modules.check(one.as_ref())?;
        }
        Ok(reached)
    }

    /// Holds `director` for new runs, and says whether it did not hold that
    /// version already. An earlier version is kept, for the runs under it,
    /// and so is one of a director that this one now spawns another of. The
    /// same one made again takes the place of the first, whose tools may use
    /// what is gone by now.
    pub fn hold(&self, director: &Arc<dyn Director>) -> Result<bool, BuildError> {
        let reached = self.checked(director)?;
        let mut held = self.versions();
        let is_new = !held.current.iter().any(|d| same(d, director));
        let (current, previous) = held.with(director, &reached);
        held.replace(current, previous)?;
        held.learned += u64::from(is_new);
        Ok(is_new)
    }

    /// Holds `director` for the runs under it alone, unless it is held for
    /// new ones.
    pub fn keep(&self, director: &Arc<dyn Director>) -> Result<bool, BuildError> {
        self.checked(director)?;
        let mut held = self.versions();
        if held.current.iter().any(|d| same(d, director)) {
            return Ok(false);
        }
        let mut previous = held.previous.clone();
        let is_new = !previous.iter().any(|d| same(d, director));
        previous.retain(|d| !same(d, director));
        previous.push(director.clone());
        let current = held.current.clone();
        held.replace(current, previous)?;
        held.learned += u64::from(is_new);
        Ok(is_new)
    }

    /// Holds `director` and no other version of its name, but one that another
    /// director held spawns.
    pub fn replace(&self, director: &Arc<dyn Director>) -> Result<(), BuildError> {
        let mut held = self.versions();
        let (current, previous) = held.with(director, &self.checked(director)?);
        let is_older = |d: &Arc<dyn Director>| {
            d.director_ref() == director.director_ref() && !same(d, director)
        };
        let previous = previous.into_iter().filter(|d| !is_older(d)).collect();
        held.replace(current, previous)?;
        held.learned += 1;
        Ok(())
    }

    /// Holds a kept version no longer, and says whether it did.
    pub fn forget(&self, reference: &str, hash: &str) -> bool {
        let mut held = self.versions();
        let (gone, previous): (Vec<_>, Vec<_>) =
            (held.previous.iter().cloned()).partition(|director| is(director, reference, hash));
        let current = held.current.clone();
        // What was held together still is without one of them.
        !gone.is_empty() && held.replace(current, previous).is_ok()
    }

    /// All that are held by now.
    pub fn directors(&self) -> Directors {
        self.versions().resolved.clone()
    }

    /// Another number once a director is held that was not before.
    pub fn learned(&self) -> u64 {
        self.versions().learned
    }
}

impl Resolver for Held {
    fn resolve(&self, reference: &str, hash: Option<&str>) -> Option<Arc<dyn Director>> {
        self.versions().resolved.resolve(reference, hash)
    }

    fn holds(&self, reference: &str) -> bool {
        self.versions().resolved.holds(reference)
    }
}

/// Told which directors are held no longer.
type LetsGo = dyn Fn(&dyn Fn(&dyn Director) -> bool) + Send + Sync;

/// The directors a [`LocalRuntime`](crate::LocalRuntime) or a `Worker`
/// serves, to change while it runs: a workflow that a user saved just now, or
/// a new version of one. It is told with the words its builder is, and
/// cloning it gives the same one.
///
/// ```
/// use corbits_core::document::Registry;
/// use corbits_core::{json, Director, LocalRuntime, WorkflowDocument};
///
/// # tokio::runtime::Runtime::new()?.block_on(async {
/// let load = |ms: u64| {
///     let nap = json!({ "id": "nap", "steps": { "sleep": { "wait": { "forMs": ms } } } });
///     Registry::new().load(&WorkflowDocument::from_json(nap)?)
/// };
/// let (first, second) = (load(10)?, load(20)?);
///
/// let runtime = LocalRuntime::builder().build()?;
/// let serving = runtime.serving();
/// serving.director(first.clone())?;
/// serving.director(second)?; // the first is kept, for the runs under it
/// assert!(serving.forget("nap", first.hash()));
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// # })?;
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
///
/// # Several workers of one hub
///
/// Tell each of them. The hub offers a run to any worker that serves its ref,
/// and one that does not hold the version a run is under decides it by the
/// one it has: an agent goes on as that, and so does a
/// [document](crate::document#when-a-document-changes) or a
/// [workflow](crate::workflow#changing-a-workflow) that fits the run. Where it
/// does not, the run is parked, and goes back to its own version at the next
/// thing it hears of a worker that holds that.
/// To never meet that, give a new version to every worker as
/// [`previous`](Self::previous) first, and then to every one as
/// [`director`](Self::director).
///
/// # What it holds
///
/// Each version it was ever given, until [`forget`](Self::forget): nothing
/// here knows which runs a hub or a store still has. One costs what it is
/// made of, for a document its steps and the tools it names, and its ref and
/// hash in each claim a worker makes. So a service that is deployed now and
/// then need not care, and one whose users save all day forgets what no run
/// is under any more.
#[derive(Clone)]
pub struct Serving {
    held: Arc<Held>,
    lets_go: Arc<LetsGo>,
    learned: Arc<dyn Fn() + Send + Sync>,
}

impl fmt::Debug for Serving {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("Serving")
            .field(&self.held.directors())
            .finish()
    }
}

impl Serving {
    /// `lets_go` is told which directors are held no longer, and `learned` is
    /// called after each change.
    pub(crate) fn new(
        held: Arc<Held>,
        lets_go: impl Fn(&dyn Fn(&dyn Director) -> bool) + Send + Sync + 'static,
        learned: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        Self {
            held,
            lets_go: Arc::new(lets_go),
            learned: Arc::new(learned),
        }
    }

    /// Decides new runs with `director` from now on, and with those it may
    /// spawn. The version it takes the place of is kept as a
    /// [`previous`](Self::previous) one, for the runs under it, and so is
    /// that of a director it spawns a newer version of. Given one that was
    /// replaced before, it goes back to that.
    ///
    /// # Errors
    ///
    /// As when it is given to the builder: nothing serves an op it may call,
    /// or another director held spawns a different version of it, which is
    /// then the one to give, made with this version. Nothing changes then.
    pub fn director(&self, director: impl Director + 'static) -> Result<(), BuildError> {
        let director: Arc<dyn Director> = Arc::new(director);
        self.held.hold(&director)?;
        (self.learned)();
        Ok(())
    }

    /// Holds a version for the runs under it, and gives it no new run. One
    /// that decides new runs goes on doing so.
    ///
    /// # Errors
    ///
    /// As when it is given to the builder. Nothing changes then.
    pub fn previous(&self, director: impl Director + 'static) -> Result<(), BuildError> {
        let director: Arc<dyn Director> = Arc::new(director);
        self.held.keep(&director)?;
        (self.learned)();
        Ok(())
    }

    /// Serves this one, and holds no other version of its name: runs under way
    /// move to it at their next cause, and those it does not fit are parked
    /// for a person. [`misfits`](crate::Runs::misfits) says which those are
    /// before you do it. [`director`](Self::director) keeps the version it
    /// takes the place of, for the runs under it.
    ///
    /// ```
    /// use std::time::Duration;
    ///
    /// use corbits_core::{Failure, Flow, LocalRuntime, Workflow};
    ///
    /// # #[tokio::main(flavor = "current_thread")]
    /// # async fn main() -> Result<(), Box<dyn std::error::Error>> {
    /// async fn nap(flow: Flow, (): ()) -> Result<(), Failure> {
    ///     flow.sleep(Duration::from_millis(1)).await;
    ///     Ok(())
    /// }
    ///
    /// let runtime = LocalRuntime::builder()
    ///     .director(Workflow::new("nap", "1", nap))
    ///     .build()?;
    /// let better = Workflow::new("nap", "2", nap);
    /// assert!(runtime.runs().misfits(&better).await?.is_empty());
    /// runtime.serving().replace(better)?;
    /// # Ok(()) }
    /// ```
    ///
    /// # Errors
    ///
    /// As [`director`](Self::director). Nothing changes then.
    pub fn replace(&self, director: impl Director + 'static) -> Result<(), BuildError> {
        let director: Arc<dyn Director> = Arc::new(director);
        self.held.replace(&director)?;
        (self.lets_go)(&|held| {
            held.director_ref() == director.director_ref() && held.hash() != director.hash()
        });
        (self.learned)();
        Ok(())
    }

    /// Lets go of a [`previous`](Self::previous) version, by its ref and
    /// [`hash`](Director::hash), and says whether it held it as one. The one
    /// that decides new runs stays.
    ///
    /// Look first that no unfinished run has the hash as its
    /// `status.director_hash`, or as its `start_hash` before it was decided
    /// on. A run that does is decided by the version for new runs, once
    /// whoever executes it at this moment lets go of it, one that was started
    /// here too. Where that does not fit what the run did, the run is parked
    /// at a gate for a person: see [`document`](crate::document) and
    /// [`workflow`](crate::workflow).
    pub fn forget(&self, reference: &str, hash: &str) -> bool {
        let forgot = self.held.forget(reference, hash);
        if forgot {
            (self.lets_go)(&|held| held.director_ref() == reference && held.hash() == hash);
            (self.learned)();
        }
        forgot
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::document::{LoadedDocument, Registry};
    use crate::{Agent, WorkflowDocument};

    /// A document whose one step runs `child`, or waits.
    fn document(id: &str, wait: u64, child: Option<&LoadedDocument>) -> LoadedDocument {
        let step = match child {
            Some(child) => json!({ "run": child.document().id() }),
            None => json!({ "wait": { "forMs": wait } }),
        };
        let written = json!({ "id": id, "steps": { "only": step } });
        let written = WorkflowDocument::from_json(written).unwrap();
        let registry = Registry::new();
        let registry = match child {
            Some(child) => registry.director(child.clone()),
            None => registry,
        };
        registry.load(&written).unwrap()
    }

    fn serving() -> Serving {
        let held = Held::of(&Served::default()).unwrap();
        Serving::new(Arc::new(held), |_| (), || ())
    }

    fn versions(serving: &Serving) -> [Vec<String>; 2] {
        let held = serving.held.directors();
        let name = |d: &Arc<dyn Director>| d.hash().to_owned();
        let mut versions = [
            held.current().map(name).collect::<Vec<_>>(),
            held.previous().map(name).collect(),
        ];
        versions[0].sort();
        versions[1].sort();
        versions
    }

    fn hashes(of: &[&LoadedDocument]) -> Vec<String> {
        let mut hashes: Vec<_> = of.iter().map(|one| one.hash().to_owned()).collect();
        hashes.sort();
        hashes
    }

    #[test]
    fn a_version_replaced_is_kept_until_it_is_forgotten() {
        let (one, two) = (document("a", 1, None), document("a", 2, None));
        let serving = serving();
        serving.director(one.clone()).unwrap();
        serving.director(two.clone()).unwrap();
        serving.director(two.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&two]), hashes(&[&one])]);
        // The one that decides new runs is not for this to take away.
        assert!(!serving.forget("a", two.hash()));
        assert!(serving.forget("a", one.hash()));
        assert!(!serving.forget("a", one.hash()));
        assert_eq!(versions(&serving), [hashes(&[&two]), vec![]]);
        // Back to the first.
        serving.director(one.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&one]), hashes(&[&two])]);
    }

    #[test]
    fn a_version_that_replaces_is_the_only_one_of_its_name() {
        let [one, two, three] = [1, 2, 3].map(|wait| document("a", wait, None));
        let other = document("b", 1, None);
        let serving = serving();
        for given in [&other, &one, &two] {
            serving.director(given.clone()).unwrap();
        }
        serving.replace(three.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&three, &other]), vec![]]);
        // One kept is made the only one, too.
        serving.director(one.clone()).unwrap();
        serving.replace(three.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&three, &other]), vec![]]);
        let why = serving.replace(Agent::new("a")).unwrap_err();
        assert!(matches!(why, BuildError::NoModel { .. }), "{why}");
        assert_eq!(versions(&serving), [hashes(&[&three, &other]), vec![]]);
    }

    #[test]
    fn a_version_given_as_previous_takes_no_new_run_until_it_is_the_director() {
        let (one, two) = (document("a", 1, None), document("a", 2, None));
        let serving = serving();
        serving.director(one.clone()).unwrap();
        serving.previous(two.clone()).unwrap();
        serving.previous(one.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&one]), hashes(&[&two])]);
        serving.director(two.clone()).unwrap();
        assert_eq!(versions(&serving), [hashes(&[&two]), hashes(&[&one])]);
    }

    #[test]
    fn a_new_child_comes_with_the_parent_made_with_it() {
        let (old, new) = (document("child", 1, None), document("child", 2, None));
        let before = document("parent", 0, Some(&old));
        let after = document("parent", 0, Some(&new));
        let serving = serving();
        serving.director(old.clone()).unwrap();
        serving.director(before.clone()).unwrap();
        let held = versions(&serving);
        let why = serving.director(new.clone()).unwrap_err();
        assert!(matches!(why, BuildError::Directors(_)), "{why}");
        assert_eq!(versions(&serving), held);
        serving.director(after.clone()).unwrap();
        let old = hashes(&[&before, &old]);
        assert_eq!(versions(&serving), [hashes(&[&after, &new]), old]);
    }

    #[test]
    fn what_nothing_serves_is_refused_and_changes_nothing() {
        let serving = serving();
        let one = document("a", 1, None);
        serving.director(one.clone()).unwrap();
        for given in [Serving::director, Serving::previous] {
            let why = given(&serving, Agent::new("a")).unwrap_err();
            assert!(matches!(why, BuildError::NoModel { .. }), "{why}");
        }
        assert_eq!(versions(&serving), [hashes(&[&one]), vec![]]);
    }
}
