//! The driven ports a director's intents reach: a model, tools, messages,
//! access, secrets and sidecars.
//!
//! An adapter implements the trait of its port, [`Inference`], [`Tools`],
//! [`Messaging`], [`Access`], [`Secrets`] or [`Isolation`], and is given to
//! [`DrivenPorts`]. One that carries the calls elsewhere as JSON implements
//! [`DrivenPort`], which every op of a port goes through; the executor reads
//! what it answers against the op's shape before the log records it.
//!
//! # Answers
//!
//! A call that failed answers a [`Failure`], and the director decides on it
//! by its code. An adapter that could not make the call at all says so with
//! a [`PortError`], which `?` turns into a failure coded `port-error`.
//!
//! # Cancellation
//!
//! An executor whose run ends cancels the [`signal`](PortContext::signal) of
//! the context and waits for the answer: an adapter answers `aborted` at
//! once, or what became of an effect that had landed. A `port-error` it
//! answers then is recorded as `aborted`, since what broke the call off is
//! most often the cancel. A tool that does not listen is
//! given [`CANCEL_GRACE`](crate::tool::CANCEL_GRACE) and then given up on;
//! an adapter of your own has no such limit. An executor that is stopped or loses its lease
//! cancels the signal too but waits for no answer: one that comes is
//! dropped, and the future may be. Whoever takes the run up next records the
//! call as `interrupted`, or makes it again when the op is
//! [`idempotent`](Op::idempotent).

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use tokio_util::sync::CancellationToken;

use super::{PortCall, PortError};
use crate::blobs::store::{BlobPart, BlobStore, ByteRange};
pub use crate::event::port::{
    AccessDecision, AccessOutput, AccessRequest, Empty, EnvelopeHash, InferenceOutput,
    ResolveInput, ResolveOutput, SealInput, SendInput, SendOutput, SidecarCallInput, StartInput,
    StartOutput, StopInput, ToolOutput, ToolsListOutput, ToolsRunInput,
};
pub use crate::event::shapes::{
    ContentBlock, InferenceOptions, InferenceSourceRef, OutboundMessage, Recipients, Role,
    StopReason, TokenUsage, ToolDefinition, Turn,
};
use crate::event::text::{Labels, Name, NonEmpty, Principal};
use crate::event::{Failure, Id, Op};
use crate::state::RunState;
use crate::tool::Tool;

/// The run and intent a driven call serves.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortContext {
    /// The run whose director asked for the call.
    pub run_id: Id,
    /// The intent the call answers, unique in its run. A call recovery makes
    /// again is of the same intent, so the two ids key an adapter's own
    /// idempotency.
    pub intent_id: Id,
    /// The run's director, for an adapter that offers each director its own,
    /// such as its tools.
    pub director_ref: Name,
    /// Who asked for the run, as the node that started it authenticated
    /// them. Absent when its `run.started` names no one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub principal: Option<Principal>,
    /// What the run is for, as whoever started it labelled it. Absent when
    /// its `run.started` has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Labels>,
    /// The run that spawned this one, for an adapter that acts for a tree.
    /// Absent for a run no other started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_run_id: Option<Id>,
    /// What a module's op makes its effect once under: the key its intent
    /// names, or else `<run id>/<intent id>`. Absent for a kernel port's op.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// Cancelled when the answer is no longer wanted: the run ended, or this
    /// executor lost it.
    #[serde(skip)]
    pub signal: CancellationToken,
    /// The run's bytes, to read those the input names and to answer some.
    #[serde(skip)]
    pub bytes: Bytes,
    /// The tools of the director that decides the run: of the very value and
    /// version, since two of one ref may hold different things.
    #[serde(skip)]
    pub(crate) carried: Vec<Tool>,
}

/// The bytes of one run, as one call of a port reaches them: the blobs its
/// input names, and those the port answers with.
#[derive(Clone)]
pub struct Bytes {
    blobs: Option<Arc<dyn BlobStore>>,
    run_id: Id,
    handed: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl fmt::Debug for Bytes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the bytes of run {}", self.run_id)
    }
}

/// The name a port's answer gives bytes the run does not hold yet: spelled
/// as a blob's, so an answer's typed shapes hold it, and no blob's own.
fn handed_name(index: usize) -> String {
    format!("sha256-{index:064x}")
}

impl Bytes {
    /// The bytes of `run_id` in `blobs`, as a call of its own.
    pub fn of(blobs: Option<Arc<dyn BlobStore>>, run_id: &Id) -> Self {
        Self {
            blobs,
            run_id: run_id.clone(),
            handed: Arc::default(),
        }
    }

    /// The bytes of a blob the run holds, or `absent`, which the port
    /// answers with. A store that cannot answer is a `port-error`.
    pub async fn open(&self, blob: &str, range: Option<ByteRange>) -> Result<Vec<u8>, Failure> {
        let part = range.map_or(BlobPart::Content, BlobPart::Range);
        let held = match &self.blobs {
            Some(blobs) => blobs.get(&self.run_id, blob, part).await,
            None => Ok(None),
        };
        let held = held.map_err(|error| Failure::new("port-error", error.message()))?;
        held.map(|body| body.bytes).ok_or_else(|| {
            let run_id = &self.run_id;
            Failure::new("absent", format!("run {run_id} does not hold blob {blob}"))
        })
    }

    /// Bytes to answer with: the descriptor to put in the output, which the
    /// executor names once it has put them into the run. A media block's
    /// source is the descriptor with the key `kind` of `blob` added. Bytes
    /// the output does not name are dropped.
    pub fn hand(&self, bytes: Vec<u8>, media_type: &str) -> Value {
        let mut handed = self.handed.lock().unwrap_or_else(PoisonError::into_inner);
        let descriptor = json!({
            "blob": handed_name(handed.len()), "mediaType": media_type, "size": bytes.len(),
        });
        handed.push(bytes);
        descriptor
    }

    /// The output with every block of handed bytes naming the blob they were
    /// put as. Bytes it does not name are not put: the run would hold a blob
    /// none of its events lists.
    pub(crate) async fn put_handed(&self, output: Value) -> Result<Value, Failure> {
        let handed = {
            let mut handed = self.handed.lock().unwrap_or_else(PoisonError::into_inner);
            std::mem::take(&mut *handed)
        };
        let mut blobs_named = HashSet::new();
        if !handed.is_empty() {
            name_blobs(&output, &mut blobs_named);
        }
        let handed = (0..).map(handed_name).zip(handed);
        let handed: Vec<_> = handed
            .filter(|(name, _)| blobs_named.contains(name.as_str()))
            .collect();
        if handed.is_empty() {
            return Ok(output);
        }
        let Some(blobs) = &self.blobs else {
            return Err(Failure::new(
                "port-error",
                "the port answered bytes and this executor has no blob store",
            ));
        };
        let mut names = HashMap::new();
        for (name, bytes) in handed {
            let put = blobs.put(&self.run_id, Some(bytes.len() as u64), &bytes);
            let put = put
                .await
                .map_err(|error| Failure::new("port-error", error.to_string()))?;
            names.insert(name, put.blob);
        }
        Ok(named(output, &names))
    }
}

/// Adds every `blob` that `output` names to `names`.
fn name_blobs<'a>(output: &'a Value, names: &mut HashSet<&'a str>) {
    match output {
        Value::Array(items) => items.iter().for_each(|item| name_blobs(item, names)),
        Value::Object(fields) => {
            for (key, value) in fields {
                names.extend(value.as_str().filter(|_| key == "blob"));
                name_blobs(value, names);
            }
        }
        _ => {}
    }
}

/// `output` with each `blob` that is a key of `names` renamed to its value.
fn named(output: Value, names: &HashMap<String, String>) -> Value {
    match output {
        Value::Array(items) => items.into_iter().map(|item| named(item, names)).collect(),
        Value::Object(fields) => {
            let field = |(key, value): (String, Value)| {
                let name = (value.as_str()).filter(|_| key == "blob");
                match name.and_then(|name| names.get(name)) {
                    Some(blob) => (key, json!(blob)),
                    None => (key, named(value, names)),
                }
            };
            fields.into_iter().map(field).collect()
        }
        other => other,
    }
}

impl PortContext {
    /// The context of a call for an intent of the run, once it has started.
    pub fn of(state: &RunState, intent_id: Id) -> Option<Self> {
        let status = &state.status;
        let run_id = status.run_id.clone()?;
        Some(Self {
            bytes: Bytes::of(None, &run_id),
            run_id,
            intent_id,
            director_ref: status.director_ref.clone()?,
            principal: status.principal.clone(),
            labels: status.labels.clone(),
            parent_run_id: state.parent_run_id(),
            key: None,
            signal: CancellationToken::new(),
            carried: Vec::new(),
        })
    }
}

/// What `inference.complete` receives: the issued input with its
/// conversation hydrated.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InferenceInput {
    /// Which of the adapter's configured sources answers, and which model of
    /// it. The credentials and the endpoint are the adapter's to hold.
    pub source: InferenceSourceRef,
    /// The whole conversation to send, oldest first: as much of the run's as
    /// the intent asked for, then the turns it added.
    pub turns: Vec<Turn>,
    /// The tools the model may call in its reply; none when empty.
    pub tools: Vec<ToolDefinition>,
    /// The limits and settings of this one request. What it leaves out is
    /// the adapter's to choose.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<InferenceOptions>,
}

/// What `isolation.deliver` receives: the sealed envelope an earlier
/// `secrets.seal` answered, which the log names only by its hash.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliverInput {
    /// The sidecar the envelope is for.
    pub sidecar_id: Id,
    /// The credential, sealed for that sidecar's key.
    pub envelope: String,
    /// What the sidecar's tools read the credential by.
    pub name: NonEmpty,
}

impl fmt::Debug for DeliverInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeliverInput")
            .field("sidecar_id", &self.sidecar_id)
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// What `secrets.seal` answers. The executor keeps the envelope beside the
/// log until it is delivered, and records its hash.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealOutput {
    /// The credential, sealed for the recipient's key.
    pub envelope: String,
    /// What the log names the envelope by.
    pub envelope_hash: String,
}

impl fmt::Debug for SealOutput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SealOutput")
            .field("envelope_hash", &self.envelope_hash)
            .finish_non_exhaustive()
    }
}

/// A driven port as JSON, whatever its ops: the input each op receives and
/// the output it answers are those of the port's typed trait, such as
/// [`Tools`].
#[async_trait]
pub trait DrivenPort: Send + Sync {
    /// Answers one call of `op`, one of the port's own.
    ///
    /// # Cancellation
    ///
    /// Answers `aborted` at once when the context's `signal` is cancelled, or
    /// what became of an effect that had landed. A future that is dropped is
    /// a call whose answer no one waits for.
    async fn call(&self, op: Op, input: Value, context: PortContext) -> Result<Value, Failure>;
}

/// What serves a module's ops, beside the kernel's driven ports.
#[async_trait]
pub trait ModuleAdapter: Send + Sync {
    /// Whether it serves the module's op of this name.
    fn serves(&self, op: &str) -> bool;

    /// Answers one call of `op`, as a driven port does. The context's `key`
    /// is the one to make the effect once under.
    ///
    /// # Cancellation
    ///
    /// As [`DrivenPort::call`].
    async fn call(&self, op: &str, input: Value, context: PortContext) -> Result<Value, Failure>;
}

/// Reads what the executor sends a port. It sends what the op takes, so
/// this fails only for a caller of another kind.
fn sent<T: serde::de::DeserializeOwned>(op: Op, input: Value) -> PortCall<T> {
    serde_json::from_value(input)
        .map_err(|error| PortError::new(format!("{op} was sent another input")).with_source(error))
}

fn answered<T: Serialize>(op: Op, output: T) -> PortCall<Value> {
    serde_json::to_value(output)
        .map_err(|error| PortError::new(format!("{op} answered no JSON")).with_source(error))
}

/// Declares a port's trait, a method per op, and gives it to `DrivenPorts`.
///
/// `typed_port! { /** Tools. */ Tools, ToolsPort, "tools", tools { /** Runs. */ run:
/// ToolsRun(ToolsRunInput) -> ToolOutput, } }` expands to `trait Tools` with
/// `async fn run(&self, input: ToolsRunInput, context: PortContext)`, a private
/// `ToolsPort` that serves `Op::ToolsRun` with it as a [`DrivenPort`], and
/// `DrivenPorts::tools`.
macro_rules! typed_port {
    ($(#[$doc:meta])* $port:ident, $adapter:ident, $name:literal, $given:ident {
        $($(#[$op_doc:meta])* $method:ident: $op:ident($input:ty) -> $output:ty,)+
    } $(or $default:expr => {
        $(#[$late_doc:meta])* $late:ident: $late_op:ident($late_input:ty) -> $late_output:ty
    })?) => {
        $(#[$doc])*
        ///
        /// What an answer, a failure and the context's `signal` mean is told of
        /// the [module](self).
        #[async_trait]
        pub trait $port: Send + Sync {
            $(
                $(#[$op_doc])*
                async fn $method(
                    &self,
                    input: $input,
                    context: PortContext,
                ) -> Result<$output, Failure>;
            )+
            $(
                $(#[$late_doc])*
                async fn $late(
                    &self,
                    _input: $late_input,
                    _context: PortContext,
                ) -> Result<$late_output, Failure> {
                    Ok($default)
                }
            )?
        }

        #[async_trait]
        impl<P: $port + ?Sized> $port for Arc<P> {
            $(
                async fn $method(
                    &self,
                    input: $input,
                    context: PortContext,
                ) -> Result<$output, Failure> {
                    (**self).$method(input, context).await
                }
            )+
            $(
                async fn $late(
                    &self,
                    input: $late_input,
                    context: PortContext,
                ) -> Result<$late_output, Failure> {
                    (**self).$late(input, context).await
                }
            )?
        }

        struct $adapter<P>(P);

        #[async_trait]
        impl<P: $port> DrivenPort for $adapter<P> {
            async fn call(
                &self,
                op: Op,
                input: Value,
                context: PortContext,
            ) -> Result<Value, Failure> {
                let answer = match op {
                    $(Op::$op => {
                        answered(op, self.0.$method(sent(op, input)?, context).await?)
                    })+
                    $(Op::$late_op => {
                        answered(op, self.0.$late(sent(op, input)?, context).await?)
                    })?
                    _ => Err(PortError::new(format!("{op} is no op of {}", $name))),
                };
                Ok(answer?)
            }
        }

        impl DrivenPorts {
            #[doc = concat!("These ports with `", $name, "` served by `adapter`.")]
            pub fn $given(self, adapter: impl $port + 'static) -> Self {
                self.with($name, Arc::new($adapter(adapter)))
            }
        }
    };
}

typed_port! {
    /// Models, by the source a run's director names.
    ///
    /// ```
    /// use std::time::SystemTime;
    ///
    /// use corbits_core::ports::driven::{
    ///     Inference, InferenceInput, InferenceOutput, PortContext, StopReason, TokenUsage, Turn,
    /// };
    /// use corbits_core::time::iso;
    /// use corbits_core::{async_trait, Failure};
    ///
    /// /// Says what it was last told.
    /// struct Parrot;
    ///
    /// #[async_trait]
    /// impl Inference for Parrot {
    ///     async fn complete(
    ///         &self,
    ///         input: InferenceInput,
    ///         _: PortContext,
    ///     ) -> Result<InferenceOutput, Failure> {
    ///         let told = input.turns.last().map(Turn::text).unwrap_or_default();
    ///         let turn = Turn::assistant(told, iso(SystemTime::now()));
    ///         let usage = TokenUsage::default(); // What the provider says it cost.
    ///         Ok(InferenceOutput::new(turn, usage, StopReason::End))
    ///     }
    /// }
    /// ```
    Inference, InferencePort, "inference", inference {
        /// The model's next turn of a conversation.
        complete: InferenceComplete(InferenceInput) -> InferenceOutput,
    }
}

typed_port! {
    /// The tools a node offers its agents.
    Tools, ToolsPort, "tools", tools {
        /// Runs a tool a model called. A tool that fails answers a result
        /// that says so, for the model to read.
        run: ToolsRun(ToolsRunInput) -> ToolOutput,
    } or ToolsListOutput { tools: Vec::new() } => {
        /// The tools there are, for a director that names none of its own:
        /// none unless given.
        list: ToolsList(Empty) -> ToolsListOutput
    }
}

typed_port! {
    /// Messages to people, by the channel each names.
    ///
    /// ```
    /// use corbits_core::ports::driven::{
    ///     Messaging, OutboundMessage, PortContext, Recipients, SendInput, SendOutput,
    /// };
    /// use corbits_core::{async_trait, Failure};
    ///
    /// /// Prints what a mail server would be given.
    /// struct Printed;
    ///
    /// #[async_trait]
    /// impl Messaging for Printed {
    ///     async fn send(
    ///         &self,
    ///         input: SendInput,
    ///         context: PortContext,
    ///     ) -> Result<SendOutput, Failure> {
    ///         let OutboundMessage { to, subject, content, .. } = input.message;
    ///         let to = match to {
    ///             Recipients::One(to) => to,
    ///             Recipients::Many(all) => all.join(", "),
    ///         };
    ///         println!("to {to}: {}", subject.unwrap_or_default());
    ///         println!("{}", content.unwrap_or_default());
    ///         // The call's own id, where the channel gives the message none.
    ///         Ok(SendOutput::delivered(context.intent_id))
    ///     }
    /// }
    /// ```
    Messaging, MessagingPort, "messaging", messaging {
        /// Sends a message.
        send: MessagingSend(SendInput) -> SendOutput,
    }
}

typed_port! {
    /// Who may do what.
    ///
    /// ```
    /// use corbits_core::ports::driven::{
    ///     Access, AccessDecision, AccessOutput, AccessRequest, PortContext,
    /// };
    /// use corbits_core::{async_trait, Failure};
    ///
    /// /// Reads by itself, and has a person asked for the rest.
    /// struct Careful;
    ///
    /// #[async_trait]
    /// impl Access for Careful {
    ///     async fn decide(
    ///         &self,
    ///         asked: AccessRequest,
    ///         _: PortContext,
    ///     ) -> Result<AccessOutput, Failure> {
    ///         Ok(AccessOutput::new(match &*asked.action {
    ///             "tool:read" => AccessDecision::Allow,
    ///             _ => AccessDecision::Ask,
    ///         }))
    ///     }
    /// }
    /// ```
    Access, AccessPort, "access", access {
        /// Whether an agent may act on a resource, or a person is to be
        /// asked.
        decide: AccessDecide(AccessRequest) -> AccessOutput,
    }
}

typed_port! {
    /// Credentials, which never enter the log.
    Secrets, SecretsPort, "secrets", secrets {
        /// Which credential a handle names for an agent, and its version.
        resolve: SecretsResolve(ResolveInput) -> ResolveOutput,
        /// Seals a credential for a sidecar's key.
        seal: SecretsSeal(SealInput) -> SealOutput,
    }
}

typed_port! {
    /// Sidecars: sandboxes that hold an agent's credentials and run its
    /// tools.
    Isolation, IsolationPort, "isolation", isolation {
        /// Starts a sidecar, and answers the key to seal for.
        start: IsolationStart(StartInput) -> StartOutput,
        /// Hands a sidecar a sealed credential.
        deliver: IsolationDeliver(DeliverInput) -> EnvelopeHash,
        /// Runs a tool inside a sidecar.
        call: IsolationCall(SidecarCallInput) -> ToolOutput,
        /// Stops a sidecar. One that is gone is no error.
        stop: IsolationStop(StopInput) -> Empty,
    }
}

/// The driven ports a node gives its executor.
///
/// ```
/// use std::sync::Arc;
///
/// use corbits_core::ports::driven::{DrivenPorts, Inference, Tools};
///
/// fn ports(model: Arc<dyn Inference>, tools: Arc<dyn Tools>) -> DrivenPorts {
///     DrivenPorts::default().inference(model).tools(tools)
/// }
/// ```
#[derive(Clone, Default)]
pub struct DrivenPorts(HashMap<&'static str, Arc<dyn DrivenPort>>);

impl fmt::Debug for DrivenPorts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DrivenPorts ")?;
        f.debug_set().entries(self.0.keys()).finish()
    }
}

impl DrivenPorts {
    /// These ports with `port` served by `adapter`, as JSON.
    ///
    /// # Panics
    ///
    /// When there is no such port: `inference`, `tools`, `messaging`,
    /// `access`, `secrets` and `isolation` are all there are.
    pub fn with(mut self, port: &'static str, adapter: Arc<dyn DrivenPort>) -> Self {
        assert!(
            Op::ALL.iter().any(|op| op.port() == port),
            "there is no driven port {port:?}"
        );
        self.0.insert(port, adapter);
        self
    }

    /// What serves the port of this name.
    pub fn get(&self, port: &str) -> Option<Arc<dyn DrivenPort>> {
        self.0.get(port).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::shapes::{ToolCall, ToolResult};

    fn context(blobs: Option<Arc<dyn BlobStore>>) -> PortContext {
        let run_id = Id::new("run-1").unwrap();
        PortContext {
            bytes: Bytes::of(blobs, &run_id),
            run_id,
            intent_id: Id::new("i1").unwrap(),
            director_ref: Name::new("d").unwrap(),
            principal: None,
            labels: None,
            parent_run_id: None,
            key: None,
            signal: CancellationToken::new(),
            carried: Vec::new(),
        }
    }

    struct Drawing;

    #[async_trait]
    impl Tools for Drawing {
        async fn run(
            &self,
            input: ToolsRunInput,
            context: PortContext,
        ) -> Result<ToolOutput, Failure> {
            let ToolCall { id, .. } = input.call;
            let mut source = context.bytes.hand(b"pixels".to_vec(), "image/png");
            source["kind"] = json!("blob");
            let image = json!({ "type": "image", "source": source });
            let result = json!({ "callId": id, "content": [image] });
            let result: ToolResult = serde_json::from_value(result).unwrap();
            Ok(ToolOutput { result })
        }

        async fn list(
            &self,
            _input: Empty,
            _context: PortContext,
        ) -> Result<ToolsListOutput, Failure> {
            Err(PortError::new("no list").into())
        }
    }

    #[tokio::test]
    async fn a_typed_port_answers_its_ops_and_the_bytes_it_hands() {
        let blobs = Arc::new(crate::blobs::store::MemoryBlobs::default());
        let port = DrivenPorts::default().tools(Drawing);
        let port = port.get("tools").unwrap();
        let context = context(Some(blobs));
        let bytes = context.bytes.clone();
        let input = json!({ "call": { "id": "c", "name": "draw", "arguments": {} }, "grants": [] });
        let run = port.call(Op::ToolsRun, input.clone(), context.clone());
        let output = bytes.put_handed(run.await.unwrap()).await.unwrap();
        let blob = output["result"]["content"][0]["source"]["blob"]
            .as_str()
            .unwrap();
        assert_eq!(bytes.open(blob, None).await.unwrap(), b"pixels");
        let list = port.call(Op::ToolsList, json!({}), context.clone()).await;
        assert_eq!(list, Err(Failure::new("port-error", "no list")));
        let other = port.call(Op::SecretsSeal, input, context).await;
        let why = "secrets.seal is no op of tools";
        assert_eq!(other, Err(Failure::new("port-error", why)));
    }

    #[tokio::test]
    async fn bytes_no_answer_names_are_not_put() {
        let blobs = Arc::new(crate::blobs::store::MemoryBlobs::default());
        let run_id = Id::new("run-1").unwrap();
        let output = json!({ "result": { "callId": "c", "content": "no picture" } });
        for held in [Some(blobs.clone() as Arc<dyn BlobStore>), None] {
            let bytes = Bytes::of(held, &run_id);
            bytes.hand(b"a draft".to_vec(), "image/png");
            assert_eq!(bytes.put_handed(output.clone()).await, Ok(output.clone()));
        }
        assert_eq!(blobs.count(&run_id), 0);
    }

    #[test]
    fn what_a_seal_holds_is_not_shown() {
        let sealed = SealOutput {
            envelope: "the-envelope".into(),
            envelope_hash: "h".into(),
        };
        assert!(!format!("{sealed:?}").contains("the-envelope"));
    }

    #[test]
    #[should_panic(expected = "there is no driven port \"tool\"")]
    fn a_misspelt_port_is_met_when_it_is_given() {
        struct Nothing;
        #[async_trait]
        impl DrivenPort for Nothing {
            async fn call(&self, _: Op, _: Value, _: PortContext) -> Result<Value, Failure> {
                unreachable!("it is never given")
            }
        }
        let _ = DrivenPorts::default().with("tool", Arc::new(Nothing));
    }
}
