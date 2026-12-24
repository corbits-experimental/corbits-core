//! The executor's operations of the log store, lease, inbox and blobs
//! reached through a server of the HTTP binding, and its `work.identity` and
//! `work.claim`.
//!
//! ```no_run
//! # async fn work() -> Result<(), Box<dyn std::error::Error>> {
//! use corbits_core::ports::http::HttpPorts;
//!
//! let ports = HttpPorts::builder("https://hub.example", "the-executor-token").build()?;
//! let identity = ports.identity().await?;
//! println!("this worker is {}", identity.executor_id);
//! # Ok(())
//! # }
//! ```

use std::fmt;
use std::future::Future;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::redirect;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{
    AckRequest, AcquireRequest, AcquireResult, AppendRequest, AppendResult, Inbox, Lease, LogStore,
    PortCall, PortError, PortErrorKind, PullRequest, ReadRequest, ReleaseRequest, ReleaseResult,
    RenewRequest, RenewResult,
};
use crate::blobs::store::{
    BlobBody, BlobPart, BlobStore, Deleting, PutError, PutResult, RunClosed,
};
use crate::director::Director;
use crate::event::number::read_integers;
use crate::event::text::BlobName;
use crate::event::{parse_event, Event, Id, Name, NewInput, ParseError, FORMAT};
use crate::frames::{head_off, HEAD_LENGTH};
use crate::in_words::debug_in_words;
use crate::problems::Problem;
use crate::transport::{
    check_endpoint, is_bearer_token, loopback, EndpointOptions, EndpointRefusal,
};

mod tls;

#[cfg(test)]
mod tests;

/// How long a connection may take to open, unless the client is told.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// How long a server may stay silent, unless the client is told.
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// The most bytes read of one answer, unless the client is told.
const MAX_ANSWER_BYTES: usize = 256 * 1024 * 1024;

/// The slowest a request is waited for on its way out, in bytes a second:
/// the server says nothing until it has the whole of it.
const SLOWEST_SEND: usize = 64 * 1024;

/// The most bytes read of a refusal's body, which is a sentence or two.
const MAX_REFUSAL_BYTES: usize = 64 * 1024;

/// A client of a node's HTTP binding, holding one executor's token.
///
/// It is an executor's [`LogStore`], [`Lease`] and [`Inbox`], and its
/// [`BlobStore`] but for `delete` and `close`, which are a node's own and
/// answer an error of kind [`PortErrorKind::Refused`]. In an `Arc` it is
/// the stores [`Executor::builder`](crate::Executor::builder) takes, all four
/// at once: a run whose large values the node keeps as blobs needs them to be
/// taken up.
///
/// It follows no redirect, dials a loopback endpoint directly and never
/// through a proxy the environment names, and gives up on a server that
/// falls silent.
#[derive(Clone)]
pub struct HttpPorts {
    http: reqwest::Client,
    base: String,
    token: String,
    idle_timeout: Duration,
    max_answer_bytes: usize,
}

impl fmt::Debug for HttpPorts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpPorts")
            .field("endpoint", &self.base)
            .field("token", &"<redacted>")
            .finish_non_exhaustive()
    }
}

/// Why a client was not made. No message repeats the token.
#[derive(thiserror::Error)]
#[non_exhaustive]
pub enum HttpSetupError {
    /// The token may not travel to the endpoint.
    #[error(transparent)]
    Endpoint(#[from] EndpointRefusal),
    /// A `ws` or `wss` endpoint: this client speaks HTTP only.
    #[error("this client speaks HTTP only: give an http or https endpoint, not {0}")]
    Scheme(String),
    /// The token cannot be sent as a bearer credential.
    #[error("the token is not a bearer token: letters, digits and ._~+/- with = only at its end")]
    Token,
    /// The CA or the platform's certificates cannot be used.
    #[error("TLS: {0}")]
    Tls(String),
    /// The HTTP client could not be made.
    #[error("the HTTP client could not be made")]
    Client(#[source] Box<dyn std::error::Error + Send + Sync>),
}

debug_in_words!(HttpSetupError);

/// The server's refusal of a call, whole: the
/// [`source`](std::error::Error::source) of the [`PortError`] it makes.
/// [`failure_of`](crate::problems::failure_of) reads its code.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[error("the server answered {status}")]
#[non_exhaustive]
pub struct RemoteError {
    /// The answer's HTTP status.
    pub status: u16,
    /// What the server said of it, when it said it as the binding does.
    pub problem: Option<Problem>,
}

impl RemoteError {
    /// Whether the server answered this status and this error.
    fn is(&self, status: u16, said: &str) -> bool {
        let problem = self.problem.as_ref();
        self.status == status && problem.is_some_and(|problem| problem.error == said)
    }

    fn of(error: &PortError) -> Option<&Self> {
        std::error::Error::source(error)?.downcast_ref()
    }
}

/// Makes an [`HttpPorts`].
#[derive(Clone)]
#[must_use]
pub struct HttpPortsBuilder {
    endpoint: String,
    token: String,
    insecure: bool,
    ca: Option<String>,
    pin: Option<String>,
    connect_timeout: Duration,
    idle_timeout: Duration,
    max_answer_bytes: usize,
}

impl fmt::Debug for HttpPortsBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The endpoint is not judged yet, and may carry a password.
        f.debug_struct("HttpPortsBuilder").finish_non_exhaustive()
    }
}

impl HttpPortsBuilder {
    /// Lets the token travel over plain `http` to a host that is not
    /// loopback, where anyone on the way can read it.
    pub fn insecure(mut self, insecure: bool) -> Self {
        self.insecure = insecure;
        self
    }

    /// Trusts the CA in this PEM text in place of the platform's.
    pub fn ca(mut self, pem: impl Into<String>) -> Self {
        self.ca = Some(pem.into());
        self
    }

    /// Takes only a server whose key is this one, besides the chain and the
    /// host name: `sha256/` and the base64 SHA-256 of its
    /// `SubjectPublicKeyInfo`.
    pub fn pin(mut self, pin: impl Into<String>) -> Self {
        self.pin = Some(pin.into());
        self
    }

    /// How long a connection may take to open: 10 seconds unless given.
    pub fn connect_timeout(mut self, timeout: Duration) -> Self {
        self.connect_timeout = timeout;
        self
    }

    /// How long the server may stay silent before a call fails: 30 seconds
    /// unless given. A call that asks the server to wait is given that wait
    /// besides, and a large request a second for each 64 KiB it sends.
    pub fn idle_timeout(mut self, timeout: Duration) -> Self {
        self.idle_timeout = timeout;
        self
    }

    /// The most bytes read of one answer: 256 MiB unless given. A run's log
    /// is read whole, so it bounds the log this client can take up.
    pub fn max_answer_bytes(mut self, bytes: usize) -> Self {
        self.max_answer_bytes = bytes;
        self
    }

    /// The client, or why its token may not travel to that endpoint. No
    /// request is sent.
    pub fn build(self) -> Result<HttpPorts, HttpSetupError> {
        let options = EndpointOptions {
            insecure: self.insecure,
            ca: self.ca.as_deref(),
            pin: self.pin.as_deref(),
        };
        let endpoint = check_endpoint(&self.endpoint, &options)?;
        if !matches!(endpoint.scheme, "http" | "https") {
            return Err(HttpSetupError::Scheme(endpoint.scheme.into()));
        }
        if !is_bearer_token(&self.token) {
            return Err(HttpSetupError::Token);
        }
        let tls = if endpoint.scheme == "https" {
            tls::config(options.ca, options.pin)?
        } else {
            tls::unused()?
        };
        let mut http = reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            // A redirect would carry the body, and maybe the token, to an
            // origin the endpoint rule never judged.
            .redirect(redirect::Policy::none())
            .connect_timeout(self.connect_timeout);
        if loopback(endpoint.host) {
            // The proxy would read the token in clear.
            http = http.no_proxy();
        }
        Ok(HttpPorts {
            http: http
                .build()
                .map_err(|error| HttpSetupError::Client(error.into()))?,
            base: self.endpoint.trim_end_matches('/').into(),
            token: self.token,
            idle_timeout: self.idle_timeout,
            max_answer_bytes: self.max_answer_bytes,
        })
    }
}

/// A director an executor holds, as a claim names it.
#[derive(Clone, Debug, Serialize)]
pub struct DirectorId {
    /// The name runs ask for it by.
    #[serde(rename = "ref")]
    pub reference: String,
    /// Which version of it this is.
    pub hash: String,
}

impl DirectorId {
    /// How a claim names `director`.
    pub fn of(director: &dyn Director) -> Self {
        Self {
            reference: director.director_ref().into(),
            hash: director.hash().into(),
        }
    }
}

/// What a worker asks of `work.claim`. It names no executor: the caller's
/// credential does.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ClaimRequest {
    /// The highest event format this worker reads.
    pub format: u64,
    /// The most runs to offer.
    pub max: u64,
    /// How long the server may hold the claim back when it has no run to
    /// offer. It answers at once when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<u64>,
    /// The directors this worker holds.
    pub directors: Vec<DirectorId>,
    /// Earlier versions of its directors this worker also holds, for runs
    /// begun on them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub previous: Vec<DirectorId>,
}

impl ClaimRequest {
    /// A claim of at most `max` runs of `directors`, answered at once.
    pub fn new(max: u64, directors: Vec<DirectorId>) -> Self {
        Self {
            format: FORMAT,
            max,
            wait_ms: None,
            directors,
            previous: Vec::new(),
        }
    }

    /// Waits up to `ms` for a run to be offered.
    #[must_use]
    pub fn wait_ms(mut self, ms: u64) -> Self {
        self.wait_ms = Some(ms);
        self
    }

    /// Takes runs begun on these earlier versions too.
    #[must_use]
    pub fn previous(mut self, directors: Vec<DirectorId>) -> Self {
        self.previous = directors;
        self
    }
}

/// The runs offered: advice, since the lease decides.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claimed {
    /// The runs, to be run in this order.
    pub run_ids: Vec<Id>,
}

/// `work.identity`'s answer: the caller's credential as the server holds
/// it. Its `executor_id` is the id the executor acquires and appends as;
/// the rest this worker does not read.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorIdentity {
    /// The id the token is of.
    pub executor_id: Name,
}

impl HttpPorts {
    /// A client of the node at `endpoint` with an executor's token.
    pub fn builder(endpoint: impl Into<String>, token: impl Into<String>) -> HttpPortsBuilder {
        HttpPortsBuilder {
            endpoint: endpoint.into(),
            token: token.into(),
            insecure: false,
            ca: None,
            pin: None,
            connect_timeout: CONNECT_TIMEOUT,
            idle_timeout: IDLE_TIMEOUT,
            max_answer_bytes: MAX_ANSWER_BYTES,
        }
    }

    /// The node it asks, for a message that names it.
    pub(crate) fn endpoint(&self) -> &str {
        &self.base
    }

    /// `work.identity`: who this worker's token is, asked before it claims.
    /// An error of kind [`PortErrorKind::Refused`] is the node refusing this
    /// worker, which no retry fixes.
    pub async fn identity(&self) -> PortCall<ExecutorIdentity> {
        self.call("/work/identity", &serde_json::Map::new()).await
    }

    /// `work.claim`: runs this worker may take up. It fails as
    /// [`HttpPorts::identity`] does.
    pub async fn claim(&self, req: &ClaimRequest) -> PortCall<Claimed> {
        let wait = Duration::from_millis(req.wait_ms.unwrap_or_default());
        self.call_waiting("/work/claim", req, wait).await
    }

    async fn call<T: DeserializeOwned>(&self, route: &str, body: &impl Serialize) -> PortCall<T> {
        self.call_waiting(route, body, Duration::ZERO).await
    }

    /// One call, whose answer the server may hold back for `wait`.
    async fn call_waiting<T: DeserializeOwned>(
        &self,
        route: &str,
        body: &impl Serialize,
        wait: Duration,
    ) -> PortCall<T> {
        let answer = self.send(route, &json(route, body)?, None, wait).await?;
        read(route, &answer.head)
    }

    /// The 2xx answer to a request, `head` and any raw bytes after it, or its
    /// refusal as an error whose source is a [`RemoteError`].
    async fn send(
        &self,
        route: &str,
        head: &[u8],
        bytes: Option<&[u8]>,
        wait: Duration,
    ) -> PortCall<Framed> {
        let request = self
            .http
            .post(format!("{}{route}", self.base))
            .bearer_auth(&self.token)
            .header(reqwest::header::CONTENT_TYPE, "application/json");
        let request = match bytes {
            None => request,
            Some(_) => request.header(HEAD_LENGTH, head.len()),
        };
        let body = [head, bytes.unwrap_or_default()].concat();
        let sending = Duration::from_secs((body.len() / SLOWEST_SEND) as u64);
        let patience = self
            .idle_timeout
            .saturating_add(wait)
            .saturating_add(sending);
        let response = answered(route, patience, request.body(body).send()).await?;
        if response.status().is_success() {
            self.framed(route, response).await
        } else {
            Err(self.refusal(route, response).await)
        }
    }

    /// The body of an answer, parted where it says its head ends.
    async fn framed(&self, route: &str, response: reqwest::Response) -> PortCall<Framed> {
        let length = response.headers().get(HEAD_LENGTH).cloned();
        let body = self.body(route, response, self.max_answer_bytes).await?;
        let Some(length) = length else {
            return Ok(Framed {
                head: body,
                bytes: None,
            });
        };
        let length = length.to_str().ok().and_then(|text| text.parse().ok());
        let parts = length.and_then(|length| head_off([body.as_slice()], length));
        let (head, bytes) = parts.ok_or_else(|| {
            let message = format!("{route}: the answer is not the head its {HEAD_LENGTH} states");
            PortError::new(message)
        })?;
        Ok(Framed {
            head,
            bytes: Some(bytes),
        })
    }

    /// What an answer that is no 2xx says, with a [`RemoteError`] as its
    /// source.
    async fn refusal(&self, route: &str, response: reqwest::Response) -> PortError {
        let status = response.status().as_u16();
        // A 4xx says the call or the caller is wrong, but for 408 and 429,
        // which say to try later.
        let kind = match status {
            408 | 429 => PortErrorKind::Failed,
            400..=499 => PortErrorKind::Refused,
            _ => PortErrorKind::Failed,
        };
        let problem = self
            .body(route, response, MAX_REFUSAL_BYTES)
            .await
            .ok()
            .and_then(|body| serde_json::from_slice::<Problem>(&body).ok());
        let said = match &problem {
            Some(Problem {
                error,
                detail: Some(detail),
            }) => format!(": {error}: {detail}"),
            Some(Problem { error, .. }) => format!(": {error}"),
            None => String::new(),
        };
        PortError::of(kind, format!("{route} answered {status}{said}"))
            .with_source(RemoteError { status, problem })
    }

    async fn body(
        &self,
        route: &str,
        mut response: reqwest::Response,
        most: usize,
    ) -> PortCall<Vec<u8>> {
        let mut body = Vec::new();
        while let Some(chunk) = answered(route, self.idle_timeout, response.chunk()).await? {
            if chunk.len() > most - body.len() {
                let message = format!("{route}: the answer is over {most} bytes");
                return Err(PortError::new(message));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}

/// An answer's body: a value in JSON, and the raw bytes a get of a blob is
/// answered after it.
struct Framed {
    head: Vec<u8>,
    bytes: Option<Vec<u8>>,
}

fn json(route: &str, value: &impl Serialize) -> PortCall<Vec<u8>> {
    serde_json::to_vec(value)
        .map_err(|error| PortError::new(format!("{route}: {error}")).with_source(error))
}

fn read<T: DeserializeOwned>(route: &str, answer: &[u8]) -> PortCall<T> {
    let value = serde_json::from_slice(answer).and_then(|mut value| {
        // JSON has one kind of number: `2.0` is the integer `2`.
        read_integers(&mut value);
        serde_json::from_value(value)
    });
    value.map_err(|error| {
        let message = format!("{route}: the answer is not what the binding says: {error}");
        PortError::new(message).with_source(error)
    })
}

/// What the server does next, or that it stayed silent for `patience`.
async fn answered<T>(
    route: &str,
    patience: Duration,
    next: impl Future<Output = reqwest::Result<T>>,
) -> PortCall<T> {
    match tokio::time::timeout(patience, next).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(error)) => {
            let error = error.without_url();
            Err(PortError::new(format!("{route}: {error}")).with_source(error))
        }
        Err(_) => Err(PortError::new(format!(
            "{route}: the server said nothing for {} ms",
            patience.as_millis()
        ))),
    }
}

#[async_trait]
impl LogStore for HttpPorts {
    async fn append(&self, req: AppendRequest) -> PortCall<AppendResult> {
        self.call("/ports/log-store/append", &req).await
    }

    async fn read(&self, req: ReadRequest) -> PortCall<Vec<Event>> {
        let events: Vec<Value> = self.call("/ports/log-store/read", &req).await?;
        let read = |event| {
            parse_event(event).map_err(|error| {
                let kind = match error {
                    ParseError::UnsupportedFormat { .. } => PortErrorKind::UnsupportedFormat,
                    _ => PortErrorKind::Failed,
                };
                PortError::of(kind, error.to_string()).with_source(error)
            })
        };
        events.into_iter().map(read).collect()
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
        let wait = Duration::from_millis(req.wait_ms.unwrap_or_default());
        self.call_waiting("/ports/inbox/pull", &req, wait).await
    }

    async fn ack(&self, req: AckRequest) -> PortCall<()> {
        let route = "/ports/inbox/ack";
        self.send(route, &json(route, &req)?, None, Duration::ZERO)
            .await
            .map(drop)
    }
}

const PUT: &str = "/ports/blobs/put";
const GET: &str = "/ports/blobs/get";
const STAT: &str = "/ports/blobs/stat";

fn nodes_own(operation: &str) -> PortError {
    let message = format!("{operation} is a node's own, and no binding carries it");
    PortError::of(PortErrorKind::Refused, message)
}

/// A blob's bytes travel raw, after the call's JSON. An answer is held whole
/// as it is read, so [`HttpPortsBuilder::max_answer_bytes`] bounds the blob
/// too.
#[async_trait]
impl BlobStore for HttpPorts {
    async fn put(
        &self,
        run_id: &Id,
        size: Option<u64>,
        bytes: &[u8],
    ) -> Result<PutResult, PutError> {
        let given = bytes.len() as u64;
        if size.is_some_and(|size| size != given) {
            return Err(PutError::Size(given));
        }
        let head = json(PUT, &json!({ "runId": run_id, "size": given }))?;
        match self.send(PUT, &head, Some(bytes), Duration::ZERO).await {
            Ok(answer) => {
                let put: PutResult = read(PUT, &answer.head)?;
                BlobName::new(&*put.blob).map_err(|error| {
                    PortError::new(format!("{PUT}: {error}")).with_source(error)
                })?;
                Ok(put)
            }
            Err(error) => {
                let closed = RemoteError::of(&error).is_some_and(|said| said.is(409, "run closed"));
                Err(if closed {
                    RunClosed(run_id.to_string()).into()
                } else {
                    error.into()
                })
            }
        }
    }

    async fn get(&self, run_id: &Id, blob: &str, part: BlobPart) -> PortCall<Option<BlobBody>> {
        let mut asked = json!({ "runId": run_id, "blob": blob });
        match part {
            BlobPart::Content => {}
            BlobPart::Range(range) => asked["range"] = json!(range),
            BlobPart::Stored => asked["stored"] = json!(true),
        }
        let head = json(GET, &asked)?;
        match self.send(GET, &head, None, Duration::ZERO).await {
            Ok(answer) => {
                let BlobHead { size } = read(GET, &answer.head)?;
                let bytes = answer.bytes.unwrap_or_default();
                Ok(Some(BlobBody { size, bytes }))
            }
            Err(error) => {
                let absent =
                    RemoteError::of(&error).is_some_and(|said| said.is(404, "no such blob"));
                if absent {
                    Ok(None)
                } else {
                    Err(error)
                }
            }
        }
    }

    async fn stat(&self, run_id: &Id, blobs: &[String]) -> PortCall<Vec<Option<u64>>> {
        let asked = json!({ "runId": run_id, "ids": blobs });
        let sizes: Vec<Option<u64>> = self.call(STAT, &asked).await?;
        if sizes.len() != blobs.len() {
            let (given, sizes) = (blobs.len(), sizes.len());
            let message = format!("{STAT}: asked of {given} blobs, answered of {sizes}");
            return Err(PortError::new(message));
        }
        Ok(sizes)
    }

    async fn delete(&self, _run_id: &Id, _what: &Deleting) -> PortCall<()> {
        Err(nodes_own("deleting blobs"))
    }

    async fn close(&self, _run_id: &Id) -> PortCall<()> {
        Err(nodes_own("closing a run's blobs"))
    }
}

#[derive(Deserialize)]
struct BlobHead {
    size: u64,
}
