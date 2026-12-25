//! A run about to be started, with what may be said of it before.

use std::future::{Future, IntoFuture};
use std::pin::Pin;
use std::sync::Arc;

use serde::Serialize;

use super::Run;
use crate::director::Director;
use crate::event::shapes::Trigger;
use crate::event::text::{NonEmpty, Principal};
use crate::event::{Id, Name};
use crate::in_words::shows;
use crate::local::drive::Because;
use crate::local::{LocalRuntime, RuntimeError};
use crate::node::drive::random_id;
use crate::node::start::StartRequest;
use crate::values::written;

/// A run about to start: `.await` it.
#[must_use = "a run starts when it is awaited"]
pub struct Start {
    runtime: LocalRuntime,
    /// Of a run started by a director's name, none.
    director: Option<Arc<dyn Director>>,
    request: Result<StartRequest, RuntimeError>,
}

shows!(Start { request });

impl Start {
    pub(in crate::local) fn new(
        runtime: LocalRuntime,
        director: Arc<dyn Director>,
        input: &impl Serialize,
    ) -> Self {
        let start = Self::named(runtime, director.director_ref(), input);
        // This one, whatever other version is held by the time it is first
        // driven.
        let hash = NonEmpty::new(director.hash()).ok();
        let start = start.with(|request| {
            request.director_hash = hash;
            Ok(())
        });
        Self {
            director: Some(director),
            ..start
        }
    }

    pub(in crate::local) fn named<I: Serialize + ?Sized>(
        runtime: LocalRuntime,
        director: &str,
        input: &I,
    ) -> Self {
        let request = || {
            let payload = written("the run's input", input)?;
            let name = Name::new(director).map_err(|why| RuntimeError::invalid(&why))?;
            let kind = NonEmpty::new("manual").expect("not empty");
            Ok(StartRequest::new(name, Trigger { kind, payload }))
        };
        Self {
            request: request(),
            runtime,
            director: None,
        }
    }

    fn with(mut self, set: impl FnOnce(&mut StartRequest) -> Result<(), RuntimeError>) -> Self {
        self.request = self.request.and_then(|mut request| {
            set(&mut request)?;
            Ok(request)
        });
        self
    }

    /// The run's id, one made for it otherwise. A second start of an id is
    /// refused as `run-exists`.
    pub fn run_id(self, run_id: impl Into<String>) -> Self {
        let run_id = Id::new(run_id);
        self.with(|request| {
            request.run_id = Some(run_id.map_err(|why| RuntimeError::invalid(&why))?);
            Ok(())
        })
    }

    /// Whom the run is for, as the caller authenticated them.
    pub fn principal(self, principal: Principal) -> Self {
        self.with(|request| {
            request.principal = Some(principal);
            Ok(())
        })
    }

    /// A label to find the run by.
    pub fn label(self, name: impl Into<String>, value: impl Into<String>) -> Self {
        let (name, value) = (name.into(), value.into());
        self.with(|request| {
            request.labels.get_or_insert_default().insert(name, value);
            Ok(())
        })
    }
}

impl IntoFuture for Start {
    type Output = Result<Run, RuntimeError>;
    type IntoFuture = Pin<Box<dyn Future<Output = Self::Output> + Send>>;

    fn into_future(self) -> Self::IntoFuture {
        Box::pin(async move {
            let Self {
                runtime,
                director,
                request,
            } = self;
            let mut request = request?;
            let inner = runtime.ready()?;
            if let Some(director) = &director {
                if inner.held.directors.hold(director)? {
                    inner.retry_unresolved();
                }
            }
            // Known before the run is, which may be driven at once.
            let run_id = request.run_id.get_or_insert_with(random_id).clone();
            if let Some(director) = &director {
                inner.held.starts(&run_id, director);
            }
            if let Err(why) = inner.node.start(request, &inner.stop).await {
                let why = RuntimeError::from(why);
                // A store that failed may have the run in its log all the same.
                if let (Some(director), false) = (&director, matches!(why, RuntimeError::Store(_)))
                {
                    inner.held.did_not_start(&run_id, director);
                }
                return Err(why);
            }
            if let Some(director) = director {
                inner.held.began(&run_id, director);
            }
            inner.go_on(&run_id, Because::Input);
            Ok(Run::new(runtime, run_id))
        })
    }
}
