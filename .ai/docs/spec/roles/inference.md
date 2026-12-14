# Role: inference

Generated from the rule records. Do not edit. Protocol 0.47.0.

An inference adapter turns a conversation and tools into a model's next turn.

## Contents

- [adapter](#adapter)
- [port](#port)
- [every adapter](#every-adapter)

## adapter

<a id="adapter.inference.anthropic"></a>
**adapter.inference.anthropic** · MUST · rows — `inference-anthropic` calls the Messages API, streamed: thinking, tool use, images and documents, cache breakpoints.

<a id="adapter.inference.anthropic.tool-names"></a>
**adapter.inference.anthropic.tool-names** · MUST · rows — `inference-anthropic` encodes tool names to 128 chars.

<a id="adapter.inference.openai"></a>
**adapter.inference.openai** · MUST · rows — `inference-openai` calls Chat Completions (or a relay), streamed: tool calls, reasoning fields, refusals.

<a id="adapter.inference.openai.tool-names"></a>
**adapter.inference.openai.tool-names** · MUST · rows — `inference-openai` encodes tool names to 64 chars.

<a id="adapter.inference.scripted.script"></a>
**adapter.inference.scripted.script** · MUST · ts — `inference-scripted` answers from a script: an array of strings, replies (`say`, `callTool`) and Failures, in order, for one adapter; or a function of each request answering its reply.

<a id="adapter.inference.scripted.function"></a>
**adapter.inference.scripted.function** · MUST · ts — A function script answers alike in every process.

<a id="adapter.inference.scripted.function.wait"></a>
**adapter.inference.scripted.function.wait** · MAY · ts — A function script may wait.

<a id="adapter.inference.scripted.function.aborted"></a>
**adapter.inference.scripted.function.aborted** · MUST · ts — An abort while a function script waits answers `aborted`.

<a id="adapter.inference.scripted.aborted"></a>
**adapter.inference.scripted.aborted** · MUST · ts — An aborted call uses no script entry.

<a id="adapter.inference.media.once"></a>
**adapter.inference.media.once** · MUST · rows — A provider adapter reads the bytes of each `blob` media source in the request ([port.shape.media.read](adapter.md#port.shape.media.read)) once per blob per call (adapter-kit's `mediaData`).

Why: a provider takes media inline in its request body, so the adapters read it at call time ([port.shape.media.read](adapter.md#port.shape.media.read)) through the kit's `mediaData`.

<a id="adapter.inference.media.base64"></a>
**adapter.inference.media.base64** · MUST · rows — A provider adapter sends the bytes of a `blob` media source as the provider takes them, base64 in the request body.

<a id="adapter.inference.media.absent"></a>
**adapter.inference.media.absent** · MUST · rows — Bytes the run does not hold fail the call `absent` ([blob.bytes.absent](adapter.md#blob.bytes.absent)) with nothing sent.

<a id="adapter.inference.default-model"></a>
**adapter.inference.default-model** · MUST · rows — The provider adapters export `DEFAULT_MODEL`; `defaultModel` (default `DEFAULT_MODEL`) answers a source that names no model.

<a id="adapter.inference.base-url"></a>
**adapter.inference.base-url** · MUST · rows — `baseUrl` replaces the provider's.

<a id="adapter.inference.key-private"></a>
**adapter.inference.key-private** · MUST · rows — The key never leaves the adapter ([adapter.convention.secret](adapter.md#adapter.convention.secret)).

<a id="adapter.inference.provider-call"></a>
**adapter.inference.provider-call** · MUST · unchecked — Both provider adapters are the kit's `providerCall` over their own request body, error mapping and stream parser.

<a id="adapter.inference.failures"></a>
**adapter.inference.failures** · MUST · rows — A provider adapter's `complete(input, context, signal)` ([port.inference.answer](#port.inference.answer)) fails, by [failure.codes.adapter](adapter.md#failure.codes.adapter):

| key                | when                                                  | answer             |
| ------------------ | ----------------------------------------------------- | ------------------ |
| `rate-limited`     | the service asked the caller to slow down             | `rate-limited`     |
| `unauthorized`     | the adapter's own credentials were refused (401, 403) | `unauthorized`     |
| `context-overflow` | the request does not fit the model's context          | `context-overflow` |
| `invalid-request`  | the service rejected the request as malformed         | `invalid-request`  |
| `provider-error`   | the service failed                                    | `provider-error`   |

<a id="adapter.inference.rate-limited"></a>
**adapter.inference.rate-limited** · MUST · rows — A provider adapter's `rate-limited` Failure is retryable, with `retryAfterMs` from `Retry-After`.

<a id="adapter.inference.scripted.entry"></a>
**adapter.inference.scripted.entry** · MUST · ts — Each call takes the next script entry: a string is `say(string)`, a Failure fails the call, and a `ScriptedTurn`, `{ content, usage?, stopReason? }`, is the assistant turn.

<a id="adapter.inference.scripted.say"></a>
**adapter.inference.scripted.say** · MUST · ts — `say(text, { usage?, thinking? })` is a text reply, after a thinking block when `thinking` is given.

<a id="adapter.inference.scripted.call-tool"></a>
**adapter.inference.scripted.call-tool** · MUST · ts — `callTool(name, args?)` is a reply calling one tool (`args` default `{}`).

<a id="adapter.inference.scripted.call-id"></a>
**adapter.inference.scripted.call-id** · MUST · ts — A tool call written without an `id` gets one from its entry's 1-based place in the script, `call-<n>` (`call-<n>-2`, ... for further calls in the same reply).

Why: so a replayed script mints the same ids.

<a id="adapter.inference.scripted.usage"></a>
**adapter.inference.scripted.usage** · MUST · ts — `usage` fills in `DEFAULT_USAGE`, `{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 }`, field by field.

Why: so every reply costs the same unless it says otherwise.

<a id="adapter.inference.scripted.stop-reason"></a>
**adapter.inference.scripted.stop-reason** · MUST · ts — `stopReason` defaults to `tool-use` for a reply that calls a tool, else `end`.

<a id="adapter.inference.scripted.at"></a>
**adapter.inference.scripted.at** · MUST · ts — A turn's `at` is the `clock` (default the wall clock) when the reply is sent.

Why: the log records it, so a replay reads the same time.

<a id="adapter.inference.scripted.requests"></a>
**adapter.inference.scripted.requests** · MUST · ts — `requests` holds every request that consumed an entry, as the model was sent it.

<a id="adapter.inference.scripted.summary"></a>
**adapter.inference.scripted.summary** · MUST · unchecked — A summary request (compaction) takes the next entry like any other.

<a id="adapter.inference.on-delta"></a>
**adapter.inference.on-delta** · MUST · rows — `onDelta(delta, context)` is the one way to show a reply as it streams: every inference adapter takes it.

<a id="adapter.inference.on-delta.fragments"></a>
**adapter.inference.on-delta.fragments** · MUST · rows — Every inference adapter calls `onDelta` with each fragment as `{ type: "text", text }`, `{ type: "thinking", thinking }` or `{ type: "tool_call", id, name, argumentsJson }` ([adapter.inference.on-delta.tool-call](#adapter.inference.on-delta.tool-call)), in order, and the `PortContext` of the call it belongs to, before `complete` resolves.

<a id="adapter.inference.on-delta.tool-call"></a>
**adapter.inference.on-delta.tool-call** · MUST · rows — Each tool call has exactly one opening delta, `argumentsJson: ""`, emitted once its `id` and `name` are known; every later delta repeats both and carries one non-empty fragment. A call delivered whole gets the opening delta and one fragment.

Why: a display can name a tool the moment the model starts calling it, show a call with no arguments, and route the fragments of interleaved calls with no state of its own.

<a id="adapter.inference.on-delta.tool-call.matches"></a>
**adapter.inference.on-delta.tool-call.matches** · MUST · rows — A call's `id` and `name` equal its finished `tool_call` block's: the decoded name, and an id the adapter mints where the provider sends none. Its fragments, in order, are exactly the JSON text parsed into that block's `arguments`.

Why: the text is never a partial value, because arguments that do not parse are kept raw, and a display can match what it streamed to the turn that lands.

<a id="adapter.inference.on-delta.tool-call.attributed"></a>
**adapter.inference.on-delta.tool-call.attributed** · MUST · rows — Fragments that cannot yet be attributed to a call (a relay that sends arguments before the call's id) are held and emitted after its opening delta; a delta never carries an empty `id`.

<a id="adapter.inference.on-delta.open"></a>
**adapter.inference.on-delta.open** · MUST · unchecked — `InferenceDelta` is an open tagged union: a consumer of `onDelta` ignores a `type` it does not know.

Why: so a kind of fragment can be added without breaking a display; addressing fragments by content block (an index, a block's end) can be added later the same way, as an additive rule.

<a id="adapter.inference.on-delta.types"></a>
**adapter.inference.on-delta.types** · MUST · unchecked — `OnDelta` and `InferenceDelta` are the kit's types (`@corbits-experimental/core-adapter-kit`).

Why: every inference adapter shares them.

<a id="adapter.inference.on-delta.provider"></a>
**adapter.inference.on-delta.provider** · MUST · rows — The provider adapters call `onDelta` as the provider's stream arrives.

<a id="adapter.inference.on-delta.scripted"></a>
**adapter.inference.on-delta.scripted** · MUST · ts — The scripted adapter calls `onDelta` once per text or thinking block of each reply, and for each tool-call block with the opening delta and one fragment holding the block's arguments serialised.

Why: so an application's display can be tested without a network.

<a id="adapter.inference.on-delta.not-replayed"></a>
**adapter.inference.on-delta.not-replayed** · MUST · unchecked — The log still records only the finished turn ([port.inference.finished-turn](#port.inference.finished-turn)), and a delta is never replayed.

<a id="adapter.inference.routed"></a>
**adapter.inference.routed** · MUST · ts — `createInferenceRouted({ adapters, fallback? })` (the kit) is one `Inference` over several, chosen by the request's `source.sourceId`: `adapters` by sourceId, and `fallback` for a source none is registered under.

Why: It lives in the kit, not among the adapters, because it backs nothing: it composes adapters already built, as the local runtime (`@corbits-experimental/core-local`) and a worker (`@corbits-experimental/core-worker`) do, and an adapter may not import another.

<a id="adapter.inference.routed.unregistered"></a>
**adapter.inference.routed.unregistered** · MUST · ts — Without a `fallback`, a source none is registered under is `invalid-request`.

<a id="adapter.inference.anthropic.request"></a>
**adapter.inference.anthropic.request** · MUST · rows — `inference-anthropic` POSTs to `<baseUrl>/v1/messages`, streamed, with `x-api-key` and `anthropic-version: 2023-06-01`: `system`, each turn a message, a cache breakpoint as `cache_control` on the block before it, tools with names encoded, and the options.

<a id="adapter.inference.anthropic.stream"></a>
**adapter.inference.anthropic.stream** · MUST · rows — `inference-anthropic` reads the Messages stream into one turn: text, tool use (name decoded, arguments the streamed JSON parsed), thinking with its signature, redacted thinking with its data, and usage, cache reads and writes included.

<a id="adapter.inference.anthropic.stop-reason"></a>
**adapter.inference.anthropic.stop-reason** · MUST · rows — `inference-anthropic` reads the provider's `stop_reason` as [port.inference.stop-reason](#port.inference.stop-reason):

| key             | when            | answer                  |
| --------------- | --------------- | ----------------------- |
| `end-turn`      | `end_turn`      | stopReason `end`        |
| `tool-use`      | `tool_use`      | stopReason `tool-use`   |
| `max-tokens`    | `max_tokens`    | stopReason `max-tokens` |
| `refusal`       | `refusal`       | stopReason `refusal`    |
| `stop-sequence` | `stop_sequence` | stopReason `end`        |
| `pause-turn`    | `pause_turn`    | stopReason `end`        |

<a id="adapter.inference.openai.request"></a>
**adapter.inference.openai.request** · MUST · rows — `inference-openai` POSTs to `<baseUrl>/chat/completions`, streamed with usage included, its key a bearer token: the system prompt and each turn as messages, tool calls as `tool_calls`, results as `tool` messages, tools with names encoded, and the options.

<a id="adapter.inference.openai.usage"></a>
**adapter.inference.openai.usage** · MUST · rows — `inference-openai` reads usage from the stream's last chunk: `prompt_tokens` less its cached tokens as input, cached tokens as cache reads, no cache writes, `completion_tokens` as output and its reasoning tokens as thinking.

<a id="adapter.inference.openai.stop-reason"></a>
**adapter.inference.openai.stop-reason** · MUST · rows — `inference-openai` reads the provider's `finish_reason` as [port.inference.stop-reason](#port.inference.stop-reason):

| key              | when             | answer                  |
| ---------------- | ---------------- | ----------------------- |
| `stop`           | `stop`           | stopReason `end`        |
| `tool-calls`     | `tool_calls`     | stopReason `tool-use`   |
| `length`         | `length`         | stopReason `max-tokens` |
| `content-filter` | `content_filter` | stopReason `refusal`    |
| `function-call`  | `function_call`  | stopReason `tool-use`   |

## port

<a id="port.inference.finished-turn"></a>
**port.inference.finished-turn** · MUST · unchecked — Live display of a reply as it streams is an inference decorator's business, outside the protocol: the log records the finished turn.

<a id="port.inference.issued"></a>
**port.inference.issued** · MUST · rows — `inference.complete` is issued as `{ source; conversation?: number; turns?: Turn[]; tools; options? }` and sent as the table's input.

Why: The log already holds every turn, so the intent names how much of the conversation it sends instead of repeating it and the log grows with the conversation, not with its square.

<a id="port.inference.answer"></a>
**port.inference.answer** · MUST · rows — `inference.complete` answers with the assistant turn, its usage and why the model stopped.

<a id="port.inference.source"></a>
**port.inference.source** · MUST · ts — `source.sourceId` names which configured inference adapter answers (a node with several routes on it) and `source.model` the model, when the adapter offers more than one.

<a id="port.inference.stop-reason"></a>
**port.inference.stop-reason** · MUST · rows — `stopReason` is `end` (it finished), `max-tokens` (it hit the output limit), `refusal` (it declined) or `tool-use` (it wants the tool calls in the turn run).

<a id="port.inference.usage"></a>
**port.inference.usage** · MUST · rows — `TokenUsage` is normative:

| field        | counts                                                              |
| ------------ | ------------------------------------------------------------------- |
| `input`      | input tokens not read from cache                                    |
| `cacheRead`  | the input tokens read from the provider's cache                     |
| `cacheWrite` | the input tokens written to the provider's cache                    |
| `output`     | every generated token thinking included                             |
| `thinking`   | the thinking share of `output` when the provider reports it, else 0 |

<a id="port.inference.served"></a>
**port.inference.served** · MUST · unchecked — `served` names the source and model that actually answered when the adapter knows it differs from the one asked (a fallback route).

<a id="port.inference.served.usage"></a>
**port.inference.served.usage** · MUST · rows — Usage is counted against `served`.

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

[adapter.listen.memory](adapter.md#adapter.listen.memory) · MUST · ts — `listen` ([port.lease.listen](lease.md#port.lease.listen), [port.inbox.listen](inbox.md#port.inbox.listen)) wakes on the change itself in the memory adapters: a push or a delayed input falling due for the inbox, an unfinished release or a lease running out for the lease.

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
