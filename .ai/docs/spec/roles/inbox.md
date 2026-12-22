# Role: inbox

Generated from the rule records. Do not edit. Protocol 0.48.0.

An inbox queues the inputs pushed to a run until the executor holding it pulls and acks them.

## Contents

- [port](#port)
- [every adapter](#every-adapter)

## port

<a id="port.inbox.pull.keeps"></a>
**port.inbox.pull.keeps** · MUST · rows — `pull` does not remove: an unacked input is delivered again on the next `pull`.

Why: the executor's dedup on `inputId` makes that safe ([input.id.dedup](executor.md#input.id.dedup)).

<a id="port.inbox.id.queued-once"></a>
**port.inbox.id.queued-once** · MUST · rows — An input id names one queued input: pushing an id still queued (unacked) leaves the first.

<a id="port.inbox.id.anew"></a>
**port.inbox.id.anew** · MUST · rows — An acked input is forgotten, so pushing its id again queues it anew.

Why: a refused input spends no id ([input.refused.no-id](../common/input.md#input.refused.no-id)), so its corrected resend can reach the run.

<a id="port.inbox.pull.wait"></a>
**port.inbox.pull.wait** · MUST · rows — With `waitMs`, a `pull` that finds nothing waits up to that long for at least one input, returning early on a push for the run or on abort (which rejects with an `AbortError`).

<a id="port.inbox.pull.wait.none"></a>
**port.inbox.pull.wait.none** · MUST · rows — A waiting `pull` with nothing pushed returns `[]` after the wait.

<a id="port.inbox.pull.max"></a>
**port.inbox.pull.max** · MUST · rows — `pull` returns at most `max` inputs.

<a id="port.inbox.push.takes-all"></a>
**port.inbox.push.takes-all** · MUST · rows — An inbox adapter takes every input pushed to it for a run it has not closed, `{ ok: true }`.

<a id="port.inbox.push.decorator"></a>
**port.inbox.push.decorator** · MAY · unchecked — A decorator in front of an inbox adapter may refuse an input it will not take, answering `{ ok: false, error }` with the input not queued (`denied` for a sender it does not accept, `examples/11-integrity/02-signed-inputs.ts`).

<a id="port.inbox.delayed"></a>
**port.inbox.delayed** · MUST · rows — An input pushed with `notBefore` is delayed: neither `pull` delivers it nor `waiting` lists its run before that time, by the inbox's clock.

Why: A timer's firing is queued so ([timer.queued](hub.md#timer.queued)).

<a id="port.inbox.delayed.pull-wakes"></a>
**port.inbox.delayed.pull-wakes** · MUST · rows — A waiting `pull` returns when a delayed input falls due.

<a id="port.inbox.delayed.ack"></a>
**port.inbox.delayed.ack** · MUST · rows — `ack` takes a delayed input back before its `notBefore`.

<a id="port.inbox.pull.order"></a>
**port.inbox.pull.order** · MUST · rows — `pull` delivers in push order, a delayed input among the others by when it was pushed, not when it fell due.

<a id="port.inbox.runs-apart"></a>
**port.inbox.runs-apart** · MUST · rows — Inputs for one run are never pulled for another.

<a id="port.inbox.waiting.lists"></a>
**port.inbox.waiting.lists** · MUST · rows — `waiting` lists the runs with an input deliverable now, the run whose input has waited longest first, at most `limit`.

<a id="port.inbox.waiting.run-id"></a>
**port.inbox.waiting.run-id** · MUST · rows — With `runId` `waiting` lists that run alone.

<a id="port.inbox.waiting.acked"></a>
**port.inbox.waiting.acked** · MUST · rows — A run whose inputs are all acked is not listed by `waiting`.

<a id="port.inbox.waiting.row"></a>
**port.inbox.waiting.row** · MUST · rows — Each row's `waitedMs` is how long the run's oldest deliverable input has been deliverable (since its push, or its `notBefore`), counted on the store's own clock.

<a id="port.inbox.delete"></a>
**port.inbox.delete** · MUST · rows — `delete({ runId })` drops every input still queued for the run, due or delayed, and no other run's; a run with none is no error.

Why: A node calls it for an id with no log ([erase.delete-run.no-log](node.md#erase.delete-run.no-log)), which may yet start a run, so an input never delivered does not outlive the content put for it; a run erased whole or deleted is closed instead ([port.inbox.close](#port.inbox.close)).

<a id="port.inbox.close"></a>
**port.inbox.close** · MUST · rows — `close({ runId })` drops every input queued for the run, due or delayed, and no other run's, and closes the run; a repeat, or a run nothing was pushed to, is no error.

Why: A node calls it when it erases a run whole or deletes it ([erase.close-first](node.md#erase.close-first), [erase.delete-run.order](node.md#erase.delete-run.order)), so an input that races the removal is refused rather than queued after it.

<a id="port.inbox.close.push"></a>
**port.inbox.close.push** · MUST · rows — A push for a run the inbox closed answers `{ ok: false, error }` with code `run-closed` and queues nothing; a pull of the run answers `[]` and `waiting` never lists it.

<a id="port.inbox.close.sticky"></a>
**port.inbox.close.sticky** · MUST · rows — A closed run stays closed for the store's life: every handle on the same backing refuses its pushes, after the store is opened again too.

<a id="port.inbox.listen"></a>
**port.inbox.listen** · MUST · rows — `listen(signal)` resolves after an input becomes deliverable at or after the call, pushed or a delayed one falling due.

<a id="port.inbox.listen.spurious"></a>
**port.inbox.listen.spurious** · MAY · unchecked — Like the lease's, the inbox's `listen` may resolve spuriously, and `waiting` stays the truth.

<a id="port.inbox.ack.idempotent"></a>
**port.inbox.ack.idempotent** · MUST · rows — `ack` is idempotent and ignores ids it does not hold: acking an input again, or an id never pushed, changes nothing and is not refused.

## every adapter

[adapter.no-opinion](adapter.md#adapter.no-opinion) · MUST · unobservable — An adapter has no opinion about runs, directors or other adapters.

[adapter.convention.secret](adapter.md#adapter.convention.secret) · MUST · rows — A key, token or password an adapter is constructed with never appears in a result, a Failure message or an event.

[failure.codes.owners](adapter.md#failure.codes.owners) · MUST · unobservable — An adapter never produces these codes otherwise:

[failure.codes.adapter](adapter.md#failure.codes.adapter) · MUST · rows — An adapter uses the other codes for the cases the table names.

[failure.codes.adapter-own](adapter.md#failure.codes.adapter-own) · MAY · unchecked — An adapter may add its own codes; [adapter.factories](../reference/adapters.md#adapter.factories) lists those this repository's adapters add.

[port.ops.data-only](adapter.md#port.ops.data-only) · MUST · unobservable — Operations never receive ports, a callback into the executor, or the log: data in, data out.

[port.factory.composes](adapter.md#port.factory.composes) · MAY · unchecked — A factory that builds an adapter may compose other ports (a secrets adapter built on a `Crypto`).

[port.failure.returned](adapter.md#port.failure.returned) · MUST · rows — A port never throws for a domain failure; it returns `Failure`.

[port.failure.programming](adapter.md#port.failure.programming) · MAY · unchecked — A port may throw for a programming error.

[port.signal.none](adapter.md#port.signal.none) · MUST · unobservable — On the log store, lease, inbox and blobs a call without an `AbortSignal` is never aborted.

[port.abort.driven](adapter.md#port.abort.driven) · MUST · rows — A driven op whose signal is aborted returns `{ ok: false, error: { code: "aborted", message } }` and never throws, an already aborted one included, so a driven op begins with `if (signal.aborted) return aborted();`.

[port.requests.schemas](adapter.md#port.requests.schemas) · MUST · rows

[port.requests.counts](adapter.md#port.requests.counts) · MUST · rows — In the request types every count is a non-negative integer, and `ttlMs`, `max`, `fromSeq` and a `listRuns` `limit` are at least 1.

[port.ops.context](adapter.md#port.ops.context) · MUST · rows — `PortContext = { runId: RunId; intentId: IntentId; key?: string; directorRef: Name; principal?: string; labels?: Labels; parentRunId?: RunId; bytes: BytesReader }` names the call's run and intent, the run's director and, where the run says, who started it, its labels and its parent.

[port.ops.context.no-sigs](adapter.md#port.ops.context.no-sigs) · MUST · rows — A `PortContext` never names the run's `sigs`.

[port.ops.context.key.not-input](adapter.md#port.ops.context.key.not-input) · MUST · rows — A module op's idempotency `key` ([port.module.key](executor.md#port.module.key)) is never part of the input.

[port.ops.context.key.may](adapter.md#port.ops.context.key.may) · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

[port.ops.four-shapes](adapter.md#port.ops.four-shapes) · MUST · rows — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

[port.ops.issued-same](adapter.md#port.ops.issued-same) · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

[port.ops.recorded-same](adapter.md#port.ops.recorded-same) · MUST · rows — Output and recorded output are the same for every op but `secrets.seal`.

[port.ops.table](adapter.md#port.ops.table) · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../reference/protocol.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

[port.ops.hydrate.same](adapter.md#port.ops.hydrate.same) · MUST · rows — The same log always hydrates to the same input.

[port.ops.hydrate.inference](adapter.md#port.ops.hydrate.inference) · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

[port.ops.hydrate.idempotent](adapter.md#port.ops.hydrate.idempotent) · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

[port.ops.hydrate.any-state](adapter.md#port.ops.hydrate.any-state) · MUST · rows — Any state of the run from its intent on hydrates an idempotent op alike.

[port.ops.hydrate.added](adapter.md#port.ops.hydrate.added) · MUST · unobservable — An op added as idempotent reads nothing a later event changes, and the protocol's tests fail for one that hydrates differently from a later state.

[port.ops.redact](adapter.md#port.ops.redact) · MUST · rows — `redactOutcome(port, op, output)` strips `envelope` from a seal output before append.

[port.ops.transient-of](adapter.md#port.ops.transient-of) · MUST · rows — `transientOf(port, op, output)` returns `Partial<{ envelopes: [hash, envelope][] }>`, the pair to remember from a seal output and nothing for any other op.

[port.shape.turn](adapter.md#port.shape.turn) · MUST · rows — `Turn` is one turn of a conversation:

[port.shape.block](adapter.md#port.shape.block) · MUST · rows — `ContentBlock` is one block of a turn, told apart by `type`:

[port.shape.block.signature](adapter.md#port.shape.block.signature) · MUST · rows — A `signature?` is an opaque provider signature, echoed back verbatim on later turns and never read by the protocol.

[port.shape.media-source](adapter.md#port.shape.media-source) · MUST · rows — `MediaSource` is where a media block's content is, told apart by `kind`; `mediaType` is a media type such as `image/png`:

[port.shape.media.read](adapter.md#port.shape.media.read) · MUST · rows — An inference adapter reads a `blob` source's bytes through `ctx.bytes` when it builds the provider's request (`mediaData`).

[port.shape.result-content.json](adapter.md#port.shape.result-content.json) · MUST · rows — An object `ResultContent` ([gate.result-content](../common/gate.md#gate.result-content)) the model reads as JSON text.

[port.shape.tool-call](adapter.md#port.shape.tool-call) · MUST · rows — A `ToolCall` is a call of tool `name`, `id` naming it in its result.

[port.shape.tool-definition](adapter.md#port.shape.tool-definition) · MUST · rows — A `ToolDefinition` is a tool as the model sees it; `inputSchema` is a JSON Schema of its `arguments`.

[port.shape.inference-options](adapter.md#port.shape.inference-options) · MUST · rows — `InferenceOptions` is per request; no other field is accepted:

[port.shape.inbound](adapter.md#port.shape.inbound) · MUST · rows — `InboundMessage` is a message that arrived (`input.message`, [input.message.no-kinds](../common/input.md#input.message.no-kinds), [input.principal](node.md#input.principal)):

[port.shape.message-id](adapter.md#port.shape.message-id) · MUST · rows — A message id (`messageId`, `inReplyTo`, `references`) is bare: no `<`, `>` or white space.

[port.shape.outbound](adapter.md#port.shape.outbound) · MUST · rows — `OutboundMessage` is a message to send (`messaging.send`):

[port.shape.attachment](adapter.md#port.shape.attachment) · MUST · rows — `Attachment` is a file in a message: a `BlobDescriptor` with its file name, `{ name: string; blob: BlobName; mediaType: MediaType; size }`.

[port.shape.send-receipt](adapter.md#port.shape.send-receipt) · MUST · rows — `SendReceipt` `{ messageId: message id; status: "delivered" | "queued" }` is what `messaging.send` answers.

[port.module.idempotent](adapter.md#port.module.idempotent) · MUST · rows — An idempotent op answers a second call with the same `key` as it answered the first.

[port.module.key.provider](adapter.md#port.module.key.provider) · MUST · unobservable — A provider's idempotency key is `key`.

[port.module.aborted](adapter.md#port.module.aborted) · MUST · rows — A module adapter's op answers an aborted signal with the `aborted` Failure.

[port.module.output](adapter.md#port.module.output) · MUST · rows — A module adapter's output must fit the op's output shape.

[port.cancel.before](adapter.md#port.cancel.before) · MUST · rows — A call to the log store, lease, inbox, blobs or crypto that its caller cancelled before the port took it is refused `aborted` and changes nothing.

[port.cancel.held](adapter.md#port.cancel.held) · MUST · rows — A held call (a `pull` waiting with `waitMs`, a `listen`) cancelled while it waits is refused `aborted`.

[port.shared.one-store](adapter.md#port.shared.one-store) · MUST · rows — Every handle on one backing of a log store, lease, inbox or blob store is one store: a handle opened before or after a write reads it, and every rule of the port holds across handles.

[sidecar.id.minted](adapter.md#sidecar.id.minted) · MUST · rows — The adapter mints the `SidecarId`.

[sidecar.adapter.ignores](adapter.md#sidecar.adapter.ignores) · MUST · rows — The adapter reads every line of the sidecar's stdout and ignores any that is not one of the messages of [sidecar.wire](../common/sidecar.md#sidecar.wire).

[sidecar.adapter.start](adapter.md#sidecar.adapter.start) · MUST · rows — The adapter answers `isolation.start` once `hello` arrives (`start-failed` if it does not within the adapter's own timeout).

[sidecar.adapter.deliver](adapter.md#sidecar.adapter.deliver) · MUST · rows — The adapter answers each `isolation.deliver` with the `delivered` or `refused` reply carrying the envelope's hash (a refusal is a `Failure`).

[sidecar.adapter.call](adapter.md#sidecar.adapter.call) · MUST · rows — The adapter sends each `isolation.call` as a `call` under an `id` distinct among the calls it has pending on that sidecar and answers it with the `result` carrying that `id`.

[sidecar.adapter.lost](adapter.md#sidecar.adapter.lost) · MUST · rows — Once the sidecar has died (exited or closed its stdin without being stopped), the adapter answers every delivery and call, pending or new, with `sidecar-lost`.

[sidecar.adapter.stop](adapter.md#sidecar.adapter.stop) · MUST · rows — On `isolation.stop` the adapter sends `stop` and ends the process itself if it has not exited after a grace period.

[blob.bytes.port-read](adapter.md#blob.bytes.port-read) · MUST · rows — A port reads bytes through its context, `ctx.bytes`.

[blob.bytes.absent](adapter.md#blob.bytes.absent) · MUST · rows — Bytes erased or never put fail the read `BytesAbsent`, and the call with code `absent`.

[input.id.encode-colon](adapter.md#input.id.encode-colon) · MUST · rows — Whoever keys a kernel input by an id from outside, such as a message's own id, encodes any colon in it (the HTTP and mail messaging adapters percent-encode `%` and `:`).

[integrity.door.adapters](adapter.md#integrity.door.adapters) · MUST · unobservable — The adapters themselves enforce nothing of the door's rules: the door in front of any of them does.

[log.append.no-secrets.adapters](adapter.md#log.append.no-secrets.adapters) · MUST · rows — Adapters that receive secret material never return it to the executor, so it cannot reach the log.
