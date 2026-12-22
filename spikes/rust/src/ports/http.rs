//! The executor's operations of the log store, lease and inbox reached
//! through a server of the HTTP binding, and its
//! `work.identity` and `work.claim`.

use async_trait::async_trait;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Inbox, Lease, LogStore,
    PortCall, PortError, PullRequest, ReadRequest, ReleaseRequest, ReleaseResult, RenewRequest,
    RenewResult,
};
use crate::director::Director;
use crate::event::{Event, Id, Name, NewInput};
use crate::transport::{endpoint_refusal, EndpointOptions};

pub struct HttpPorts {
    http: reqwest::Client,
    base: String,
    token: String,
}

/// A director an executor holds, as a claim names it.
#[derive(Clone, Debug, Serialize)]
pub struct DirectorId {
    #[serde(rename = "ref")]
    pub reference: String,
    pub hash: String,
}

impl DirectorId {
    pub fn of(director: &dyn Director) -> Self {
        Self {
            reference: director.director_ref().into(),
            hash: director.hash().into(),
        }
    }
}

/// A claim names no executor: the caller's credential does.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimRequest {
    pub max: u64,
    pub directors: Vec<DirectorId>,
    pub format: u64,
}

/// The runs offered: advice, since the lease decides.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claimed {
    pub run_ids: Vec<Id>,
}

/// `work.identity`'s answer: the caller's credential as the server holds
/// it. Its `executor_id` is the id the executor acquires and appends as;
/// the rest this worker does not read.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorIdentity {
    pub executor_id: Name,
}

/// What a server answered that is not a port's answer.
pub enum Refusal {
    /// A 4xx but 408 and 429: the server refuses this worker.
    Refused(PortError),
    /// Anything else, tried again later.
    Failed(PortError),
}

impl HttpPorts {
    /// A client of the server at `base`, refused before any request when
    /// the token may not travel there (`endpoint_refusal`). The rule admits
    /// `ws` and `wss`, but this client speaks HTTP only, so it refuses them
    /// itself. TLS is reqwest's: with its `rustls-tls` or `native-tls`
    /// feature an `https` endpoint is served; this spike builds without
    /// one, so it reaches only plain http.
    pub fn new(base: &str, token: &str, insecure: bool) -> Result<Self, PortError> {
        let options = EndpointOptions {
            insecure,
            ..EndpointOptions::default()
        };
        if let Some(refusal) = endpoint_refusal(base, &options) {
            return Err(PortError(refusal.message));
        }
        if base.starts_with("ws") {
            return Err(PortError(
                "this client speaks HTTP only: give an http or https endpoint, not ws or wss"
                    .into(),
            ));
        }
        Ok(Self {
            http: reqwest::Client::new(),
            base: base.trim_end_matches('/').into(),
            token: token.into(),
        })
    }

    /// `work.identity`: who this worker's token is, asked before it claims.
    pub async fn identity(&self) -> Result<ExecutorIdentity, Refusal> {
        self.work("/work/identity", &serde_json::Map::new()).await
    }

    pub async fn claim(&self, req: &ClaimRequest) -> Result<Claimed, Refusal> {
        self.work("/work/claim", req).await
    }

    /// One `work` call: any 4xx but 408 and 429 is the server refusing
    /// this worker, which no retry fixes.
    async fn work<T: DeserializeOwned>(
        &self,
        route: &str,
        body: &impl Serialize,
    ) -> Result<T, Refusal> {
        let response = self.send(route, body).await.map_err(Refusal::Failed)?;
        let status = response.status();
        let refused = status.is_client_error() && status.as_u16() != 408 && status.as_u16() != 429;
        if !status.is_success() {
            let error = PortError(format!(
                "{route} answered {status}: {}",
                response.text().await.unwrap_or_default()
            ));
            return Err(if refused {
                Refusal::Refused(error)
            } else {
                Refusal::Failed(error)
            });
        }
        response
            .json()
            .await
            .map_err(|e| Refusal::Failed(read_error(route, e)))
    }

    async fn send(
        &self,
        route: &str,
        body: &impl Serialize,
    ) -> Result<reqwest::Response, PortError> {
        let url = format!("{}{route}", self.base);
        let request = self.http.post(url).bearer_auth(&self.token).json(body);
        request
            .send()
            .await
            .map_err(|error| PortError(format!("{route}: {}", error.without_url())))
    }

    /// A route's answer; a non-2xx names the route and the status, never
    /// the token or the body sent.
    async fn call<T: DeserializeOwned>(&self, route: &str, body: &impl Serialize) -> PortCall<T> {
        let response = self.checked(route, body).await?;
        response
            .json()
            .await
            .map_err(|error| read_error(route, error))
    }

    async fn call_empty(&self, route: &str, body: &impl Serialize) -> PortCall<()> {
        self.checked(route, body).await.map(drop)
    }

    async fn checked(&self, route: &str, body: &impl Serialize) -> PortCall<reqwest::Response> {
        let response = self.send(route, body).await?;
        match response.status() {
            status if status.is_success() => Ok(response),
            status => Err(PortError(format!("{route} answered {status}"))),
        }
    }
}

fn read_error(route: &str, error: reqwest::Error) -> PortError {
    PortError(format!(
        "{route}: the answer is not what the binding says: {}",
        error.without_url()
    ))
}

#[async_trait]
impl LogStore for HttpPorts {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.call("/ports/log-store/append", &req).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        self.call("/ports/log-store/read", &req).await
    }
}

#[async_trait]
impl Lease for HttpPorts {
    async fn acquire(&self, req: AcquireRequest) -> PortCall<AcquireResult> {
        self.call("/ports/lease/acquire", &req).await
    }

    async fn renew(&self, req: RenewRequest) -> PortCall<RenewResult> {
        self.call("/ports/lease/renew", &req).await
    }

    async fn release(&self, req: ReleaseRequest) -> PortCall<ReleaseResult> {
        self.call("/ports/lease/release", &req).await
    }
}

#[async_trait]
impl Inbox for HttpPorts {
    async fn pull(&self, req: PullRequest) -> PortCall<Vec<NewInput>> {
        self.call("/ports/inbox/pull", &req).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        self.call_empty("/ports/inbox/ack", &req).await
    }
}
