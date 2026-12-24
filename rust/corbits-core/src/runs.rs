//! The runs of some stores, from a process that need hold none of their code.

use serde::Serialize;

use crate::director::Director;
use crate::event::shapes::MediaSource;
use crate::event::text::{BlobName, MediaType};
use crate::event::{Failure, Id};
use crate::local::{LocalRuntime, Run, RuntimeError, Start};
use crate::names::NamesDirector;
use crate::node::NodeError;
use crate::ports::stores::Stores;
use crate::sealed::Seal;
use crate::workflow::Misfit;

/// Every run of some stores: to start, find, follow and end them, from a
/// process that need hold none of their code, such as a web server or an
/// operator's command. It works on no run: a
/// [`LocalRuntime`] or a worker of the same stores does.
///
/// ```
/// use corbits_core::{DirectorName, Failure, Flow, Gate, GateAnswer};
/// use corbits_core::{LocalRuntime, Runs, Stores, Workflow};
///
/// /// What both sides know of it.
/// const ORDER: DirectorName<String, bool> = DirectorName::new("shop/order");
///
/// async fn order(flow: Flow, _item: String) -> Result<bool, Failure> {
///     Ok(flow.ask(Gate::approval("manager")).await?.is_approved())
/// }
///
/// # #[tokio::main(flavor = "current_thread")]
/// # async fn main() -> Result<(), Box<dyn std::error::Error>> {
/// let stores = Stores::in_memory();
/// // In the process that does the work:
/// let worker = LocalRuntime::builder()
///     .stores(stores.clone())
///     .director(Workflow::new(ORDER, "1", order))
///     .build()?;
///
/// // In the one that serves people:
/// let runs = Runs::over(stores);
/// let run = runs.start(ORDER, "lamp").run_id("order-7").await?;
/// let gate = run.gate("manager").await?;
/// run.answer(&gate, GateAnswer::approved()).await?;
/// assert!(run.output::<bool>().await?);
/// # drop(worker);
/// # Ok(()) }
/// ```
///
/// # A run that nobody takes
///
/// It cannot tell whether a worker of the run is only late. Of a run that no
/// worker has ever taken, [`gate`](Run::gate), [`settled`](Run::settled),
/// [`ended`](Run::ended) and [`output`](Run::output) fail after 30 seconds,
/// as long as a lease lasts, with [`RuntimeError::Unresolved`]. Of one whose
/// workers are gone, or have no turn to spare, they fail so with
/// [`RuntimeError::Unheld`], once it had something to go on with for as long: a
/// message, an answer, a call cut short. One that waits for a person or a time
/// has nothing. The next call waits as long again.
#[derive(Clone, Debug)]
pub struct Runs(LocalRuntime);

impl Runs {
    /// The runs of these stores, whoever works on them. It works on none.
    pub fn over(stores: Stores) -> Self {
        Self(LocalRuntime::front(stores))
    }

    pub(crate) fn of(runtime: LocalRuntime) -> Self {
        Self(runtime)
    }

    /// Starts a run of a director by its name. Await it, once all is set:
    /// `runs.start(TRIP, &trip).run_id("b-1").await?`.
    ///
    /// # Errors
    ///
    /// As [`LocalRuntime::start`]. That nobody serves the name is told by
    /// what waits for the run.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "a name is `Copy`, and reads best as it is"
    )]
    pub fn start<I: Serialize + ?Sized>(
        &self,
        director: impl NamesDirector<I>,
        input: &I,
    ) -> Start {
        self.0.start_by_name(director.name(Seal), input)
    }

    /// A run by its id, whoever started it.
    ///
    /// # Errors
    ///
    /// `no-such-run` when no log has it.
    pub async fn open(&self, run_id: &str) -> Result<Run, RuntimeError> {
        self.0.open(run_id).await
    }

    /// Those that have not ended, the newest first.
    ///
    /// # Errors
    ///
    /// When a store does not answer.
    pub async fn live(&self) -> Result<Vec<Run>, RuntimeError> {
        self.0.live().await
    }

    /// The live runs of `director`'s name that it could not go on with, and
    /// why: they would be parked. Ask before it is deployed. It reads the log
    /// of each run of that name.
    ///
    /// They are those of `director` alone: a run whose own version you go on
    /// holding, by `previous`, goes on under that. A run that is parked already
    /// and fits is not among them: [`resume`](Run::resume) it once `director` is
    /// deployed.
    ///
    /// # Errors
    ///
    /// When a store does not answer.
    pub async fn misfits(
        &self,
        director: &impl Director,
    ) -> Result<Vec<(Run, Misfit)>, RuntimeError> {
        let mut found = Vec::new();
        for run in self.live().await? {
            if run.director().await?.as_deref() == Some(director.director_ref()) {
                let misfit = run.misfit(director).await?;
                found.extend(misfit.map(|why| (run, why)));
            }
        }
        Ok(found)
    }
}

impl Stores {
    /// Puts bytes beside a run, `image/png` say, and answers what a block of its
    /// input, or of an answer to its gate, names them by. The run may be one
    /// that is yet to start, by the id it will have: bytes for one that never
    /// does stay until someone deletes them. [`Run::attach`](crate::Run::attach)
    /// does it for a run there is.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a media type that is none or when there are no
    /// blobs, and as the blob store fails.
    pub async fn attach(
        &self,
        run_id: &Id,
        bytes: &[u8],
        media_type: &str,
    ) -> Result<MediaSource, RuntimeError> {
        let media_type = MediaType::new(media_type).map_err(|why| RuntimeError::invalid(&why))?;
        let Some(blobs) = &self.blobs else {
            let why = "these stores have no blobs to attach to";
            return Err(RuntimeError::Refused(Failure::new("invalid-request", why)));
        };
        let put = blobs.put(run_id, Some(bytes.len() as u64), bytes).await;
        let put = put.map_err(|why| RuntimeError::from(NodeError::from(why)))?;
        Ok(MediaSource::Blob {
            blob: BlobName::new(put.blob).map_err(|why| RuntimeError::store(&why))?,
            media_type,
            size: put.size,
        })
    }
}
