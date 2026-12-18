# Role: inbox

Generated from the rule records. Do not edit. Protocol 0.47.1.

An inbox queues the inputs pushed to a run until the executor holding it pulls and acks them.

## Contents

- [adapter](#adapter)
- [port](#port)
- [every adapter](#every-adapter)

## adapter

<a id="adapter.inbox.waiting.reads"></a>
**adapter.inbox.waiting.reads** · MUST · unchecked — `waiting` reads the earliest due input of each run (an index on `due`; a scan in `inbox-fs`).

## port

<a id="port.inbox.interface"></a>
**port.inbox.interface** · MUST · unchecked — The inbox port is `Inbox`:

```ts
interface Inbox {
  push(req: PushRequest, signal?): Promise<PushResult>; // called by nodes and messaging adapters
  pull(req: PullRequest, signal?): Promise<NewInput[]>; // called by the executor
  ack(req: AckRequest, signal?): Promise<void>;
  waiting(req: WaitingRequest, signal?): Promise<Waiting[]>;
  listen(signal: AbortSignal): Promise<void>; // called by a node
  delete(req: DeleteRunRequest, signal?): Promise<void>; // called by a node
  close(req: DeleteRunRequest, signal?): Promise<void>; // called by a node
}
type PushRequest = { runId; input: NewInput; notBefore?: IsoTime };
type PushResult = { ok: true } | { ok: false; error: Failure };
type PullRequest = { runId; max: number; waitMs?: number; maxBytes?: number };
type AckRequest = { runId; inputIds: string[] };
type WaitingRequest = { limit: number; runId? };
type Waiting = { runId; waitedMs: number };
```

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

[adapter.no-opinion](adapter.md#adapter.no-opinion) · MUST · unchecked — An adapter has no opinion about runs, directors or other adapters.

[adapter.convention.factory](adapter.md#adapter.convention.factory) · MUST · unchecked — An adapter exports one factory, `create<Port><Name>`, taking one options object (`<Port><Name>Options`), or nothing when it has no options, defaulting to `{}` when every option is optional.

[adapter.convention.factory.returns](adapter.md#adapter.convention.factory.returns) · MUST · unchecked — An adapter's factory returns its port; what a caller may use beside the port (a test seam, a receive entry point) is intersected with it, as `Messaging & { sent }`, never a wrapper holding the port.

[adapter.convention.fetch](adapter.md#adapter.convention.fetch) · MUST · unchecked — An adapter that calls out over HTTP takes `fetch?: Fetch`, the kit's `(url: string, init?: RequestInit) => Promise<Response>`, defaulting to the global fetch; the global fetch and any shim of it fit.

[adapter.convention.app-owned](adapter.md#adapter.convention.app-owned) · MUST · ts — A database or client an app builds (a `bun:sqlite` `Database`, a `postgres` client) is the app's to dispose: the adapters it is passed to never close it.

[adapter.convention.codes](adapter.md#adapter.convention.codes) · MUST · unchecked — Any code an adapter produces other than those of [failure.codes](../common/failure.md#failure.codes) is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories), the one place adapter codes are listed.

[adapter.convention.builders](adapter.md#adapter.convention.builders) · MUST · unchecked — An adapter builds a Failure with the protocol's `failure`, a failed result with `failed`, and an aborted one with `aborted`.

[adapter.convention.tool-codes](adapter.md#adapter.convention.tool-codes) · MUST · unchecked — Any `error.code` a tools adapter sets other than `not-found` is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories) too.

[adapter.convention.secret](adapter.md#adapter.convention.secret) · MUST · rows — A key, token or password an adapter is constructed with never appears in a result, a Failure message or an event.

[adapter.store.backing](adapter.md#adapter.store.backing) · MUST · ts — Each lease and inbox adapter is backed:

[adapter.store.clock](adapter.md#adapter.store.clock) · MUST · rows — The lease and inbox adapters take `clock?: Clock` (the protocol's `() => Date`, [port.clock](../common/port.md#port.clock)), which says when a lease runs out and when a delayed input falls due.

[adapter.sql.tables](adapter.md#adapter.sql.tables) · MUST · ts — Each sqlite and postgres adapter creates and owns its own tables.

[adapter.sql.migrate](adapter.md#adapter.sql.migrate) · MUST · ts — The postgres adapters migrate on first use, each under its own advisory lock id.

[adapter.store.families](adapter.md#adapter.store.families) · MUST · unchecked — The families mix: a jsonl log store with a postgres lease is as valid as one family throughout.

[adapter.listen.memory](adapter.md#adapter.listen.memory) · MUST · ts — `listen` ([port.lease.listen](lease.md#port.lease.listen), [port.inbox.listen](#port.inbox.listen)) wakes on the change itself in the memory adapters: a push or a delayed input falling due for the inbox, an unfinished release or a lease running out for the lease.

[adapter.listen.polling](adapter.md#adapter.listen.polling) · MUST · ts — The fs, sqlite and postgres adapters, which another process may write, listen by polling every 250 ms (`listenByPolling` from the kit), which a spurious wake allows ([port.lease.listen.spurious](lease.md#port.lease.listen.spurious)).

[adapter.sidecar.tools](adapter.md#adapter.sidecar.tools) · MUST · unchecked — A sidecar's tools are the kit's `Tool`s, the same values `createToolsFromHandlers` takes, and read delivered material with `credential(name)` ([sidecar.material.by-name](../common/sidecar.md#sidecar.material.by-name)).

[adapter.sidecar.run](adapter.md#adapter.sidecar.run) · MUST · ts — `runSidecar({ tools })` is the whole sidecar side of the control channel for a command of one's own: [sidecar.key](../common/sidecar.md#sidecar.key), [sidecar.hello-first](../common/sidecar.md#sidecar.hello-first), [sidecar.deliver.open](../common/sidecar.md#sidecar.deliver.open), [sidecar.call.run](../common/sidecar.md#sidecar.call.run), [sidecar.call.concurrent](../common/sidecar.md#sidecar.call.concurrent) and [sidecar.stop](../common/sidecar.md#sidecar.stop).

[adapter.sidecar.reference](adapter.md#adapter.sidecar.reference) · MUST · ts — The kit's reference sidecar is `runSidecar` with no tools, run from source (`sidecarChildSource`).

[failure.codes.owners](adapter.md#failure.codes.owners) · MUST · unchecked — An adapter never produces these codes otherwise:

[failure.codes.adapter](adapter.md#failure.codes.adapter) · MUST · rows — An adapter uses the other codes for the cases the table names.

[failure.codes.adapter-own](adapter.md#failure.codes.adapter-own) · MAY · unchecked — An adapter may add its own codes; [adapter.factories](../reference/adapters.md#adapter.factories) lists those this repository's adapters add.

[port.ops.data-only](adapter.md#port.ops.data-only) · MUST · unchecked — Operations never receive ports, a callback into the executor, or the log: data in, data out.

[port.factory.composes](adapter.md#port.factory.composes) · MAY · unchecked — A factory that builds an adapter may compose other ports (a secrets adapter built on a `Crypto`).

[port.failure.returned](adapter.md#port.failure.returned) · MUST · unchecked — A port never throws for a domain failure; it returns `Failure`.

[port.failure.programming](adapter.md#port.failure.programming) · MAY · unchecked — A port may throw for a programming error.

[port.signal.none](adapter.md#port.signal.none) · MUST · unchecked — On the log store, lease, inbox and blobs a call without an `AbortSignal` is never aborted.

[port.abort.driven](adapter.md#port.abort.driven) · MUST · rows — A driven op whose signal is aborted returns `{ ok: false, error: { code: "aborted", message } }` and never throws, an already aborted one included, so a driven op begins with `if (signal.aborted) return aborted();`.

[port.failed](adapter.md#port.failed) · MUST · ts — The protocol exports `failed({ message, code?, retryable?, retryAfterMs? })`: `failure(...)` as a failed result, assignable to every `PortResult`.

[port.requests.schemas](adapter.md#port.requests.schemas) · MUST · types

[port.requests.counts](adapter.md#port.requests.counts) · MUST · rows — In the request types every count is a non-negative integer, and `ttlMs`, `max`, `fromSeq` and a `listRuns` `limit` are at least 1.

[port.ops.signature](adapter.md#port.ops.signature) · MUST · unchecked — A driven op is `(input, context, signal) => Promise<PortResult<Output>>`.

[port.ops.context](adapter.md#port.ops.context) · MUST · rows — `PortContext = { runId: RunId; intentId: IntentId; key?: string; directorRef: Name; principal?: string; labels?: Labels; parentRunId?: RunId; bytes: BytesReader }` names the call's run and intent, the run's director and, where the run says, who started it, its labels and its parent.

[port.ops.context.no-sigs](adapter.md#port.ops.context.no-sigs) · MUST · rows — A `PortContext` never names the run's `sigs`.

[port.ops.context.bytes](adapter.md#port.ops.context.bytes) · MUST · types

[port.ops.context.key.not-input](adapter.md#port.ops.context.key.not-input) · MUST · ts — A module op's idempotency `key` ([port.module.key](executor.md#port.module.key)) is never part of the input.

[port.ops.context.key.may](adapter.md#port.ops.context.key.may) · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

[port.ops.context.built](adapter.md#port.ops.context.built) · MUST · types

[port.ops.output.bytes](adapter.md#port.ops.output.bytes) · MUST · ts — A port's output names bytes it hands over with `bytes(source, mediaType)` ([blob.bytes.hand-over](executor.md#blob.bytes.hand-over)).

[port.ops.types](adapter.md#port.ops.types) · MUST · types

[port.ops.four-shapes](adapter.md#port.ops.four-shapes) · MUST · types — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

[port.ops.issued-same](adapter.md#port.ops.issued-same) · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

[port.ops.recorded-same](adapter.md#port.ops.recorded-same) · MUST · unchecked — Output and recorded output are the same for every op but `secrets.seal`.

[port.ops.table](adapter.md#port.ops.table) · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../common/kind.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

[port.ops.hydrate](adapter.md#port.ops.hydrate) · MUST · types

[port.ops.hydrate.same](adapter.md#port.ops.hydrate.same) · MUST · unchecked — The same log always hydrates to the same input.

[port.ops.hydrate.inference](adapter.md#port.ops.hydrate.inference) · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

[port.ops.hydrate.idempotent](adapter.md#port.ops.hydrate.idempotent) · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

[port.ops.hydrate.any-state](adapter.md#port.ops.hydrate.any-state) · MUST · rows — Any state of the run from its intent on hydrates an idempotent op alike.

[port.ops.hydrate.added](adapter.md#port.ops.hydrate.added) · MUST · ts — An op added as idempotent reads nothing a later event changes, and the protocol's tests fail for one that hydrates differently from a later state.

[port.ops.redact](adapter.md#port.ops.redact) · MUST · rows — `redactOutcome(port, op, output)` strips `envelope` from a seal output before append.

[port.ops.transient-of](adapter.md#port.ops.transient-of) · MUST · rows — `transientOf(port, op, output)` returns `Partial<{ envelopes: [hash, envelope][] }>`, the pair to remember from a seal output and nothing for any other op.

[port.shape.turn](adapter.md#port.shape.turn) · MUST · rows — `Turn` is one turn of a conversation:

[port.shape.block](adapter.md#port.shape.block) · MUST · rows — `ContentBlock` is one block of a turn, told apart by `type`:

[port.shape.block.signature](adapter.md#port.shape.block.signature) · MUST · rows — A `signature?` is an opaque provider signature, echoed back verbatim on later turns and never read by the protocol.

[port.shape.media-source](adapter.md#port.shape.media-source) · MUST · rows — `MediaSource` is where a media block's content is, told apart by `kind`; `mediaType` is a media type such as `image/png`:

[port.shape.image-block](adapter.md#port.shape.image-block) · MUST · ts — `imageBlock(descriptor)` builds an image block of bytes in the run's blobs, or of `bytes(source, mediaType)` a writer hands over.

[port.shape.media.read](adapter.md#port.shape.media.read) · MUST · rows — An inference adapter reads a `blob` source's bytes through `ctx.bytes` when it builds the provider's request (`mediaData`).

[port.shape.result-content.json](adapter.md#port.shape.result-content.json) · MUST · ts — An object `ResultContent` ([gate.result-content](../common/gate.md#gate.result-content)) the model reads as JSON text.

[port.shape.tool-call](adapter.md#port.shape.tool-call) · MUST · types — A `ToolCall` is a call of tool `name`, `id` naming it in its result.

[port.shape.tool-definition](adapter.md#port.shape.tool-definition) · MUST · types — A `ToolDefinition` is a tool as the model sees it; `inputSchema` is a JSON Schema of its `arguments`.

[port.shape.inference-options](adapter.md#port.shape.inference-options) · MUST · rows — `InferenceOptions` is per request; no other field is accepted:

[port.shape.inbound](adapter.md#port.shape.inbound) · MUST · rows — `InboundMessage` is a message that arrived (`input.message`, [input.message.no-kinds](../common/input.md#input.message.no-kinds), [input.principal](node.md#input.principal)):

[port.shape.message-id](adapter.md#port.shape.message-id) · MUST · rows — A message id (`messageId`, `inReplyTo`, `references`) is bare: no `<`, `>` or white space.

[port.shape.outbound](adapter.md#port.shape.outbound) · MUST · rows — `OutboundMessage` is a message to send (`messaging.send`):

[port.shape.attachment](adapter.md#port.shape.attachment) · MUST · rows — `Attachment` is a file in a message: a `BlobDescriptor` with its file name, `{ name: string; blob: BlobName; mediaType: MediaType; size }`.

[port.shape.send-receipt](adapter.md#port.shape.send-receipt) · MUST · rows — `SendReceipt` `{ messageId: message id; status: "delivered" | "queued" }` is what `messaging.send` answers.

[port.module.adapter](adapter.md#port.module.adapter) · MUST · types

[port.module.idempotent](adapter.md#port.module.idempotent) · MUST · ts — An idempotent op answers a second call with the same `key` as it answered the first.

[port.module.key.provider](adapter.md#port.module.key.provider) · MUST · unchecked — A provider's idempotency key is `key`.

[port.module.aborted](adapter.md#port.module.aborted) · MUST · ts — A module adapter's op answers an aborted signal with the `aborted` Failure.

[port.module.output](adapter.md#port.module.output) · MUST · ts — A module adapter's output must fit the op's output shape.

[port.module.checked-ports](adapter.md#port.module.checked-ports) · MUST · unchecked — Every node's `ports` (`ExecutorOptions`, `@corbits-experimental/core-local`'s, a worker's) is checked as written by `CheckedPorts`: under a port's name only that port, and under any other name only that module's adapter.

[port.module.checked-ports.refused](adapter.md#port.module.checked-ports.refused) · MUST · unchecked — Under `CheckedPorts`, `inferenc: ...`, a plain object, or one module's adapter under another's name does not compile.

[port.module.cases](adapter.md#port.module.cases) · MUST · unchecked — `moduleAdapterCases` takes the fixture `ModuleFixture = { module; calls }`, `calls` an input per op the adapter answers without error, and holds an adapter to:

[port.cancel.before](adapter.md#port.cancel.before) · MUST · rows — A call to the log store, lease, inbox, blobs or crypto that its caller cancelled before the port took it is refused `aborted` and changes nothing.

[port.cancel.held](adapter.md#port.cancel.held) · MUST · rows — A held call (a `pull` waiting with `waitMs`, a `listen`) cancelled while it waits is refused `aborted`.

[port.shared.one-store](adapter.md#port.shared.one-store) · MUST · rows — Every handle on one backing of a log store, lease, inbox or blob store is one store: a handle opened before or after a write reads it, and every rule of the port holds across handles.

[sidecar.spec.launch](adapter.md#sidecar.spec.launch) · MUST · ts — An isolation adapter interprets `command` or `image` as it launches (a subprocess, a container), and passes `env`.

[sidecar.spec.options](adapter.md#sidecar.spec.options) · MUST · ts — Limits and working directories are the adapter's options, not part of the request.

[sidecar.id.minted](adapter.md#sidecar.id.minted) · MUST · rows — The adapter mints the `SidecarId`.

[sidecar.adapter.ignores](adapter.md#sidecar.adapter.ignores) · MUST · ts — The adapter reads every line of the sidecar's stdout and ignores any that is not one of the messages of [sidecar.wire](../common/sidecar.md#sidecar.wire).

[sidecar.adapter.start](adapter.md#sidecar.adapter.start) · MUST · rows — The adapter answers `isolation.start` once `hello` arrives (`start-failed` if it does not within the adapter's own timeout).

[sidecar.adapter.deliver](adapter.md#sidecar.adapter.deliver) · MUST · rows — The adapter answers each `isolation.deliver` with the `delivered` or `refused` reply carrying the envelope's hash (a refusal is a `Failure`).

[sidecar.adapter.call](adapter.md#sidecar.adapter.call) · MUST · ts — The adapter sends each `isolation.call` as a `call` under an `id` distinct among the calls it has pending on that sidecar and answers it with the `result` carrying that `id`.

[sidecar.adapter.lost](adapter.md#sidecar.adapter.lost) · MUST · rows — Once the sidecar has died (exited or closed its stdin without being stopped), the adapter answers every delivery and call, pending or new, with `sidecar-lost`.

[sidecar.adapter.stop](adapter.md#sidecar.adapter.stop) · MUST · ts — On `isolation.stop` the adapter sends `stop` and ends the process itself if it has not exited after a grace period.

[sidecar.reference](adapter.md#sidecar.reference) · MUST · ts — An adapter given no `command` runs the kit's reference sidecar (`@corbits-experimental/core-adapter-kit`, inside the `image` where there is one), which holds what it opens and runs no tools.

[blob.bytes.port-read](adapter.md#blob.bytes.port-read) · MUST · types — A port reads bytes through its context, `ctx.bytes`.

[blob.bytes.absent](adapter.md#blob.bytes.absent) · MUST · rows — Bytes erased or never put fail the read `BytesAbsent`, and the call with code `absent`.

[input.id.encode-colon](adapter.md#input.id.encode-colon) · MUST · rows — Whoever keys a kernel input by an id from outside, such as a message's own id, encodes any colon in it (the HTTP and mail messaging adapters percent-encode `%` and `:`).

[integrity.door.adapters](adapter.md#integrity.door.adapters) · MUST · unchecked — The adapters themselves enforce nothing of the door's rules: the door in front of any of them does.

[log.append.no-secrets.adapters](adapter.md#log.append.no-secrets.adapters) · MUST · unchecked — Adapters that receive secret material never return it to the executor, so it cannot reach the log.
