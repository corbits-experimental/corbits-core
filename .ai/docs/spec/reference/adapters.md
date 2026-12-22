# Reference: adapters

Generated from the rule records. Do not edit. Protocol 0.48.0.

The adapters of this repository and `@corbits-experimental/core-adapter-kit`. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [adapter](#adapter)

## adapter

<a id="adapter.package"></a>
**adapter.package** · MUST · unchecked — One package per adapter under `packages/adapters/<name>`, named `@corbits-experimental/core-adapter-<name>`, depending on `@corbits-experimental/core-protocol` and optionally `@corbits-experimental/core-adapter-kit`, never on another adapter.

<a id="adapter.convention.factory"></a>
**adapter.convention.factory** · MUST · unchecked — An adapter exports one factory, `create<Port><Name>`, taking one options object (`<Port><Name>Options`), or nothing when it has no options, defaulting to `{}` when every option is optional.

<a id="adapter.convention.factory.returns"></a>
**adapter.convention.factory.returns** · MUST · unchecked — An adapter's factory returns its port; what a caller may use beside the port (a test seam, a receive entry point) is intersected with it, as `Messaging & { sent }`, never a wrapper holding the port.

<a id="adapter.convention.fetch"></a>
**adapter.convention.fetch** · MUST · unchecked — An adapter that calls out over HTTP takes `fetch?: Fetch`, the kit's `(url: string, init?: RequestInit) => Promise<Response>`, defaulting to the global fetch; the global fetch and any shim of it fit.

<a id="adapter.convention.app-owned"></a>
**adapter.convention.app-owned** · MUST · ts — A database or client an app builds (a `bun:sqlite` `Database`, a `postgres` client) is the app's to dispose: the adapters it is passed to never close it.

<a id="adapter.convention.codes"></a>
**adapter.convention.codes** · MUST · unchecked — Any code an adapter produces other than those of [failure.codes](../common/failure.md#failure.codes) is in the "adds" column of [adapter.factories](#adapter.factories), the one place adapter codes are listed.

<a id="adapter.convention.builders"></a>
**adapter.convention.builders** · MUST · unchecked — An adapter builds a Failure with the protocol's `failure`, a failed result with `failed`, and an aborted one with `aborted`.

<a id="adapter.convention.tool-codes"></a>
**adapter.convention.tool-codes** · MUST · unchecked — Any `error.code` a tools adapter sets other than `not-found` is in the "adds" column of [adapter.factories](#adapter.factories) too.

<a id="adapter.kit.readme"></a>
**adapter.kit.readme** · MUST · unchecked — The README of `@corbits-experimental/core-adapter-kit` lists every export.

<a id="adapter.factories.notation"></a>
**adapter.factories.notation** · MUST · unchecked — In the table of [adapter.factories](#adapter.factories) an option is `?` when optional; the options type is `<Port><Name>Options`, or "(none)"; a tools adapter adds `error.code` values of its results; a named return type (such as `MessagingMemory`) is the intersection shown.

<a id="adapter.factories"></a>
**adapter.factories** · MUST · unchecked — Every adapter's factory, its options, what it returns and the codes it adds to [failure.codes](../common/failure.md#failure.codes) are as each package's `src/index.ts` declares them:

| factory                     | options                                                                                                   | returns                                                       | adds                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| `createAccessCedar`         | `policies`, `entities?`, `schema?`, `types?`                                                              | `Access`                                                      | `cedar-error`                                                |
| `createAccessGrants`        | `rules`, `clock?`                                                                                         | `Access`                                                      |                                                              |
| `createAccessOpenfga`       | `apiUrl`, `storeId`, `authorizationModelId?`, `token?`, `relation?`, `askRelation?`, `toTuple?`, `fetch?` | `Access`                                                      |                                                              |
| `createAccessStatic`        | `rules`                                                                                                   | `Access`                                                      |                                                              |
| `createBlobsFs`             | `dir`                                                                                                     | `Blobs`                                                       |                                                              |
| `createBlobsPostgres`       | `sql`                                                                                                     | `Blobs`                                                       |                                                              |
| `createBlobsSqlite`         | `database`                                                                                                | `Blobs`                                                       |                                                              |
| `createCryptoWebcrypto`     | (none)                                                                                                    | `Crypto`                                                      |                                                              |
| `createIntegritySha256`     | `crypto?`, `signingKey?`                                                                                  | `IntegrityScheme`, with `key: string` when given `signingKey` |                                                              |
| `createInboxFs`             | `dir`, `clock?`                                                                                           | `Inbox`                                                       |                                                              |
| `createInboxMemory`         | `clock?` (all optional)                                                                                   | `Inbox`                                                       |                                                              |
| `createInboxPostgres`       | `sql`, `clock?`                                                                                           | `Inbox`                                                       |                                                              |
| `createInboxSqlite`         | `database`, `clock?`                                                                                      | `Inbox`                                                       |                                                              |
| `createInferenceAnthropic`  | `apiKey`, `baseUrl?`, `fetch?`, `defaultModel?`, `onDelta?`                                               | `Inference`                                                   |                                                              |
| `createInferenceOpenai`     | `apiKey`, `baseUrl?`, `fetch?`, `defaultModel?`, `onDelta?`                                               | `Inference`                                                   |                                                              |
| `createInferenceScripted`   | `script`, `onDelta?`, `clock?`                                                                            | `Inference & { requests }`                                    | `script-exhausted`                                           |
| `createIsolationDocker`     | `image?`, `docker?`, `network?`, `mounts?`, `cpus?`, `memoryMb?`, `workdir?` (all optional)               | `Isolation & AsyncDisposable`                                 | `open-failed`                                                |
| `createIsolationInprocess`  | `crypto`, `tools?`                                                                                        | `Isolation`                                                   | `open-failed`                                                |
| `createIsolationSubprocess` | `workdir?`, `env?`, `spawn?`, `helloTimeoutMs?`, `stopGraceMs?` (all optional)                            | `Isolation & AsyncDisposable`                                 | `open-failed`                                                |
| `createLeaseFs`             | `dir`, `clock?`                                                                                           | `Lease`                                                       |                                                              |
| `createLeaseMemory`         | `clock?` (all optional)                                                                                   | `Lease`                                                       |                                                              |
| `createLeasePostgres`       | `sql`, `clock?`                                                                                           | `Lease`                                                       |                                                              |
| `createLeaseSqlite`         | `database`, `clock?`                                                                                      | `Lease`                                                       |                                                              |
| `createLogStoreJsonl`       | `dir`                                                                                                     | `LogStore`                                                    |                                                              |
| `createLogStoreMemory`      | (none)                                                                                                    | `LogStore`                                                    |                                                              |
| `createLogStorePostgres`    | `sql`                                                                                                     | `LogStore`                                                    |                                                              |
| `createLogStoreSqlite`      | `database`                                                                                                | `LogStore`                                                    |                                                              |
| `createSecretsEnv`          | `crypto`, `handles`, `env?`                                                                               | `Secrets`                                                     | `seal-failed`                                                |
| `createSecretsInfisical`    | `crypto`, `token`, `projectId`, `environment`, `handles`, `baseUrl?`, `fetch?`                            | `Secrets`                                                     | `seal-failed`                                                |
| `createSecretsMemory`       | `crypto`, `entries`                                                                                       | `Secrets`                                                     | `seal-failed`                                                |
| `createSecretsVault`        | `crypto`, `address`, `token`, `handles`, `mount?`, `namespace?`, `fetch?`                                 | `Secrets`                                                     | `seal-failed`                                                |
| `createToolsLsp`            | `workdir`, `servers`, `timeoutMs?`, `inner?`, `diagnoseAfter?`                                            | `Tools & AsyncDisposable`                                     |                                                              |
| `createToolsMail`           | `messaging`                                                                                               | `Tools`                                                       | `error.code`: `send-failed`, or the messaging Failure's code |
| `createToolsMcp`            | `servers`, `fetch?`                                                                                       | `Tools & AsyncDisposable`                                     | `error.code`: `tool-error`                                   |
| `createToolsPosix`          | `workdir`, `shell?`, `env?`, `timeoutMs?`, `authorize?`                                                   | `Tools`                                                       | `error.code`: `denied`                                       |
| `createMessagingHttp`       | `inbox`, `blobs`, `webhookUrl?`, `headers?`, `resolveRun?`, `fetch?`                                      | `Messaging & { receive }`                                     |                                                              |
| `createMessagingMail`       | `inbox`, `blobs`, `smtp`, `from`, `resolveRun`, `imap?`                                                   | `Messaging & { receive } & AsyncDisposable`                   |                                                              |
| `createMessagingMemory`     | (none)                                                                                                    | `Messaging & { sent }`                                        |                                                              |

<a id="adapter.log-store.backing"></a>
**adapter.log-store.backing** · MUST · ts — Each log store is backed:

| adapter              | backing                                    | notes                                                                                                                                                                     |
| -------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log-store-memory`   | a map in this process                      | [adapter.log-store.memory.frozen](#adapter.log-store.memory.frozen)                                                                                                       |
| `log-store-jsonl`    | `<dir>/<runId>/log.jsonl` and `head.json`  | append = write + fsync, then `head.json` (head, committed bytes, token) as the commit record; an append reads `head.json` and only the bytes committed since it last read |
| `log-store-sqlite`   | `bun:sqlite`, a database the app builds    | `events(run_id, seq, id, at, json)` with `UNIQUE(run_id, seq)` and `UNIQUE(run_id, id)` and `log_heads(run_id, token)`; one IMMEDIATE transaction per append              |
| `log-store-postgres` | `postgres` driver, a client the app builds | the same tables; an advisory lock per run serializes appends; migration lock 7402113                                                                                      |

<a id="adapter.log-store.memory.frozen"></a>
**adapter.log-store.memory.frozen** · MUST · ts — In `log-store-memory` events are frozen as they come in (the caller's objects too) and read out as stored, so a caller cannot rewrite history.

Why: so a caller cannot rewrite history.

<a id="adapter.log-store.token"></a>
**adapter.log-store.token** · MUST · ts — A store keeps a run's current token beside its log (`head.json`, `log_heads`).

Why: with [log.append.lease.no-port](../roles/log-store.md#log.append.lease.no-port), any log store works with any lease adapter.

<a id="adapter.log-store.rev"></a>
**adapter.log-store.rev** · MUST · ts — Each store numbers every append that adds events from one counter and keeps a run's latest number, whether it has ended and its `run.started` labels beside its log:

| store               | kept in                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| memory              | a map                                                                                        |
| jsonl               | `rev`, `ended` and `labels` in `head.json` with the counter in `<dir>/rev.json` under a lock |
| sqlite and postgres | a `log_runs` table (`rev` unique, `ended`) with a `log_labels` table                         |

<a id="adapter.log-store.rev.postgres"></a>
**adapter.log-store.rev.postgres** · MUST · unchecked — `log-store-postgres` takes the counter from a one-row `log_rev` table, which serializes appends that add events.

<a id="adapter.log-store.cursor"></a>
**adapter.log-store.cursor** · MUST · ts — A `listRuns` cursor ([port.log.list.cursor](../roles/log-store.md#port.log.list.cursor)) is the number of the run's latest append that added events, so a page resumes after the last run it listed.

<a id="adapter.log-store.jsonl.forgets"></a>
**adapter.log-store.jsonl.forgets** · MUST · ts — `log-store-jsonl` forgets the ids it has read of a run once that run's terminal event is appended.

<a id="adapter.log-store.delete"></a>
**adapter.log-store.delete** · MUST · ts — A log store's `delete` ([port.log.delete.all](../roles/log-store.md#port.log.delete.all)) removes a map's entries, the run's directory in `log-store-jsonl`, its rows in sqlite and postgres.

<a id="adapter.log-store.jsonl.read"></a>
**adapter.log-store.jsonl.read** · MUST · ts — The one way to read a jsonl log is the adapter's own `read`: `await createLogStoreJsonl({ dir }).read({ runId })` resolves the run's committed events, in order, which `runState.fold` takes as they are.

<a id="adapter.log-store.jsonl.bytes"></a>
**adapter.log-store.jsonl.bytes** · MUST · ts — A reader of its own reads only the first `bytes` bytes of `log.jsonl`, `bytes` being the field of `head.json`: lines past it are a batch whose append did not finish, never part of the log.

Why: a crash between the write and the commit record leaves such a batch.

<a id="adapter.store.backing"></a>
**adapter.store.backing** · MUST · ts — Each lease and inbox adapter is backed:

| adapter          | backing                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `lease-memory`   | a map in this process                                                                                       |
| `lease-fs`       | `<dir>/<runId>/lease.json`, read-modify-write under an `O_EXCL` lock file                                   |
| `lease-sqlite`   | a `leases` table; acquire is one IMMEDIATE transaction                                                      |
| `lease-postgres` | a `leases` table; acquire is one conditional upsert; migration lock 7402114                                 |
| `inbox-memory`   | a map in this process; a waiting pull wakes on a push                                                       |
| `inbox-fs`       | `<dir>/<runId>/inbox/`, one file per unacked input, named by when it was pushed, then when it is due        |
| `inbox-sqlite`   | an `inbox` table with a `due` column; an ack deletes the row, so an id pushed again after it is queued anew |
| `inbox-postgres` | an `inbox` table, as sqlite; migration lock 7402115                                                         |

<a id="adapter.store.clock"></a>
**adapter.store.clock** · MUST · rows — The lease and inbox adapters take `clock?: Clock` (the protocol's `() => Date`, [port.clock](protocol.md#port.clock)), which says when a lease runs out and when a delayed input falls due.

<a id="adapter.lease.count"></a>
**adapter.lease.count** · MUST · rows — The lease adapters count leases up from 1 (`nextLease`), stored as integers.

<a id="adapter.lease.expiry"></a>
**adapter.lease.expiry** · MUST · ts — The lease adapters keep a released lease's expiry at the epoch, or at the release's time when it is released `unfinished`, so `abandoned` is every lease whose expiry has passed and is not the epoch.

<a id="adapter.lease.abandoned.reads"></a>
**adapter.lease.abandoned.reads** · MUST · unchecked — `abandoned` reads an index on `expires_at` in sqlite and postgres, and scans the run directories in `lease-fs`.

<a id="adapter.inbox.waiting.reads"></a>
**adapter.inbox.waiting.reads** · MUST · unchecked — `waiting` reads the earliest due input of each run (an index on `due`; a scan in `inbox-fs`).

<a id="adapter.sql.tables"></a>
**adapter.sql.tables** · MUST · ts — Each sqlite and postgres adapter creates and owns its own tables.

<a id="adapter.sql.migrate"></a>
**adapter.sql.migrate** · MUST · ts — The postgres adapters migrate on first use, each under its own advisory lock id.

<a id="adapter.store.families"></a>
**adapter.store.families** · MUST · unchecked — The families mix: a jsonl log store with a postgres lease is as valid as one family throughout.

<a id="adapter.listen.memory"></a>
**adapter.listen.memory** · MUST · ts — `listen` ([port.lease.listen](../roles/lease.md#port.lease.listen), [port.inbox.listen](../roles/inbox.md#port.inbox.listen)) wakes on the change itself in the memory adapters: a push or a delayed input falling due for the inbox, an unfinished release or a lease running out for the lease.

<a id="adapter.listen.polling"></a>
**adapter.listen.polling** · MUST · ts — The fs, sqlite and postgres adapters, which another process may write, listen by polling every 250 ms (`listenByPolling` from the kit), which a spurious wake allows ([port.lease.listen.spurious](../roles/lease.md#port.lease.listen.spurious)).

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

<a id="adapter.inference.scripted.function.aborted"></a>
**adapter.inference.scripted.function.aborted** · MUST · ts — An abort while a function script waits answers `aborted`.

<a id="adapter.inference.scripted.aborted"></a>
**adapter.inference.scripted.aborted** · MUST · ts — An aborted call uses no script entry.

<a id="adapter.inference.media.once"></a>
**adapter.inference.media.once** · MUST · rows — A provider adapter reads the bytes of each `blob` media source in the request ([port.shape.media.read](../roles/adapter.md#port.shape.media.read)) once per blob per call (adapter-kit's `mediaData`).

Why: a provider takes media inline in its request body, so the adapters read it at call time ([port.shape.media.read](../roles/adapter.md#port.shape.media.read)) through the kit's `mediaData`.

<a id="adapter.inference.media.base64"></a>
**adapter.inference.media.base64** · MUST · rows — A provider adapter sends the bytes of a `blob` media source as the provider takes them, base64 in the request body.

<a id="adapter.inference.media.executor-keeps"></a>
**adapter.inference.media.executor-keeps** · MUST · unchecked — The executor keeps small blobs it has read, so an image a conversation carries is not fetched from the store every turn.

<a id="adapter.inference.default-model"></a>
**adapter.inference.default-model** · MUST · rows — The provider adapters export `DEFAULT_MODEL`; `defaultModel` (default `DEFAULT_MODEL`) answers a source that names no model.

<a id="adapter.inference.base-url"></a>
**adapter.inference.base-url** · MUST · rows — `baseUrl` replaces the provider's.

<a id="adapter.inference.provider-call"></a>
**adapter.inference.provider-call** · MUST · unchecked — Both provider adapters are the kit's `providerCall` over their own request body, error mapping and stream parser.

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
**adapter.inference.on-delta.not-replayed** · MUST · unchecked — The log still records only the finished turn ([port.inference.finished-turn](../roles/inference.md#port.inference.finished-turn)), and a delta is never replayed.

<a id="adapter.inference.routed"></a>
**adapter.inference.routed** · MUST · rows — `createInferenceRouted({ adapters, fallback? })` (the kit) is one `Inference` over several, chosen by the request's `source.sourceId`: `adapters` by sourceId, and `fallback` for a source none is registered under.

Why: It lives in the kit, not among the adapters, because it backs nothing: it composes adapters already built, as the local runtime (`@corbits-experimental/core-local`) and a worker (`@corbits-experimental/core-worker`) do, and an adapter may not import another.

<a id="adapter.inference.routed.unregistered"></a>
**adapter.inference.routed.unregistered** · MUST · rows — Without a `fallback`, a source none is registered under is `invalid-request`.

<a id="adapter.tools.tool"></a>
**adapter.tools.tool** · MUST · ts — A tool is the kit's `Tool`: a `ToolDefinition` (`name`, `description`, `inputSchema`) with its `handler`.

<a id="adapter.tools.tool.flat"></a>
**adapter.tools.tool.flat** · MUST · unchecked — A `Tool` is one flat value given once wherever tools are taken (an agent's or a workflow's `tools`, `createIsolationInprocess`, `runSidecar`, `createToolsFromHandlers`).

<a id="adapter.tools.input.typed"></a>
**adapter.tools.input.typed** · MUST · ts — With `input`, an arktype type, the handler's arguments are typed by it and the definition's `inputSchema` is its JSON Schema.

<a id="adapter.tools.input.checked"></a>
**adapter.tools.input.checked** · MUST · rows — With `input`, the model's arguments are checked against it before the handler runs: a mismatch is an `isError` result naming the field (`arguments for weather: city must be a string (was a number)`), which the model can correct.

<a id="adapter.tools.input.none"></a>
**adapter.tools.input.none** · MUST · ts — Without `input`, `inputSchema` (default `{ type: "object" }`) is offered as it stands and the handler reads `Record<string, unknown>`.

<a id="adapter.tools.description"></a>
**adapter.tools.description** · MUST · ts — `description` defaults to empty, for a tool only a workflow action calls.

Why: a tool only a workflow action calls needs none.

<a id="adapter.tools.handler"></a>
**adapter.tools.handler** · MUST · rows — A handler is `(args, use) => ToolAnswer | Promise<ToolAnswer>`; `use` is `{ call, grants, signal, credential(name), context }`: `call` for its id, `credential` for material delivered to the sidecar it runs in.

<a id="adapter.tools.handler.context"></a>
**adapter.tools.handler.context** · MUST · ts — A handler's `context` is the call's `PortContext` ([port.ops.context](../roles/adapter.md#port.ops.context): the run, the intent, the run's director, who started it, its labels and its parent run), on a tools port and in a sidecar alike.

Why: the `PortContext` is [port.ops.context](../roles/adapter.md#port.ops.context): the run, the intent, the run's director, who started it, its labels and its parent run.

<a id="adapter.tools.answer"></a>
**adapter.tools.answer** · MUST · ts — A handler answers with the content alone (a string, blocks, or a structured value: an object the model reads as JSON) or with a result without the call id, `{ content, isError?, error?, detail? }`.

Why: a structured value is an object the model reads as JSON.

<a id="adapter.tools.answer.result-keys"></a>
**adapter.tools.answer.result-keys** · MUST · ts — An object is read as a result when every key it has is a result's and it has `content` or `pending`; any other object is the content.

<a id="adapter.tools.answer.pending"></a>
**adapter.tools.answer.pending** · MUST · ts — `{ pending: { request? } }` needs no `content`: the answer to the gate it opens becomes the call's result.

<a id="adapter.tools.answer.throw"></a>
**adapter.tools.answer.throw** · MUST · ts — A throw is the tool's own failure ([port.tools.own-failure](../roles/tools.md#port.tools.own-failure)), an `isError` result with its message.

Why: a throw is the tool's own failure ([port.tools.own-failure](../roles/tools.md#port.tools.own-failure)).

<a id="adapter.tools.answer.none"></a>
**adapter.tools.answer.none** · MUST · ts — An answer that is none of these (`undefined`, a number) is the tool's own failure, an `isError` result naming the tool's handler.

<a id="adapter.tools.posix"></a>
**adapter.tools.posix** · MUST · ts — `tools-posix` offers the file, shell and git tools of [adapter.tools.list](#adapter.tools.list), inside `workdir`, symlinks followed.

<a id="adapter.tools.posix.authorize"></a>
**adapter.tools.posix.authorize** · MUST · ts — `tools-posix` takes an optional `authorize(call, grants)` re-check, whose refusal is coded `denied`.

<a id="adapter.tools.posix.tools"></a>
**adapter.tools.posix.tools** · MUST · ts — `posixTools(options)` returns the `Tool`s `createToolsPosix(options)` is built over: the same names, schemas, path checks ([adapter.tools.path.inside](#adapter.tools.path.inside)), `.git` refusal ([adapter.tools.posix.git-dir](#adapter.tools.posix.git-dir)) and `authorize` re-check ([adapter.tools.posix.authorize](#adapter.tools.posix.authorize)), wherever they run.

Why: so the reference coding tools can run where isolation puts tools, a sidecar ([adapter.sidecar.tools](#adapter.sidecar.tools)) or `createIsolationInprocess`, with nothing re-implemented.

<a id="adapter.tools.lsp"></a>
**adapter.tools.lsp** · MUST · ts — `tools-lsp` offers the language-server tools of [adapter.tools.list](#adapter.tools.list), from servers it starts on first use.

Why: the tools are those of [adapter.tools.list](#adapter.tools.list).

<a id="adapter.tools.lsp.inner"></a>
**adapter.tools.lsp.inner** · MUST · ts — `tools-lsp` composes an `inner` Tools port, appending diagnostics after the tools named in `diagnoseAfter` (none by default).

<a id="adapter.tools.lsp.dispose"></a>
**adapter.tools.lsp.dispose** · MUST · unchecked — `tools-lsp` is `Tools & AsyncDisposable`: disposing shuts the servers.

<a id="adapter.tools.mail"></a>
**adapter.tools.mail** · MUST · ts — `tools-mail` offers `send_mail` over a `Messaging` it is given.

<a id="adapter.tools.mail.failure"></a>
**adapter.tools.mail.failure** · MUST · ts — A messaging Failure is an `isError` result coded with its code, or `send-failed`, the Failure in `detail`.

<a id="adapter.tools.mcp"></a>
**adapter.tools.mcp** · MUST · ts — `tools-mcp` offers the tools of Model Context Protocol servers over Streamable HTTP and stdio: one JSON-RPC client over a transport per server.

<a id="adapter.tools.mcp.namespaced"></a>
**adapter.tools.mcp.namespaced** · MUST · ts — `tools-mcp` namespaces tools `<server>__<tool>` when there are several servers.

<a id="adapter.tools.mcp.content"></a>
**adapter.tools.mcp.content** · MUST · ts — `tools-mcp` maps MCP content to `ResultContent`.

<a id="adapter.tools.mcp.dispose"></a>
**adapter.tools.mcp.dispose** · MUST · ts — Disposing `tools-mcp` ends sessions and processes.

<a id="adapter.tools.kit-handlers"></a>
**adapter.tools.kit-handlers** · MUST · unchecked — All four tools adapters build on the kit's `createToolsFromHandlers` over `Tool`s (tools-mcp with its tools read from its servers).

<a id="adapter.tools.bad-argument"></a>
**adapter.tools.bad-argument** · MUST · rows — tools-posix, tools-lsp and tools-mail define their tools with `defineTool`, so a bad argument is refused as [adapter.tools.input.checked](#adapter.tools.input.checked) says.

Why: the three define their tools with `defineTool` ([adapter.tools.input.checked](#adapter.tools.input.checked)).

<a id="adapter.tools.no-definitions"></a>
**adapter.tools.no-definitions** · MUST · ts — No tools adapter exports `ToolDefinition` constants. A tools adapter whose tools are local handlers with no lifetime of their own may export a function returning its `Tool`s, built from the same options as its factory ([adapter.tools.posix.tools](#adapter.tools.posix.tools)).

Why: an agent that leaves out `tools` takes the port's list, so an exported definition would be a second, drifting list; a function of the factory's options is that list. `tools-lsp` (a server pool), `tools-mcp` and `tools-mail` do not qualify.

<a id="adapter.tools.list"></a>
**adapter.tools.list** · MUST · ts — The tools and their arguments (`?`: optional); a tool's name is what a policy matches, as `tool:<name>` ([port.access.words](../roles/access.md#port.access.words)):

| tool             | adapter | arguments                                                                                                                                                      |
| ---------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_file`      | posix   | `path`, `offset?` (first line, from 0), `limit?` (lines); answers with 1-based line numbers                                                                    |
| `write_file`     | posix   | `path`, `content` (the whole file; parent directories are created)                                                                                             |
| `edit_file`      | posix   | `path`, `old_string` (must occur once), `new_string`, `replace_all?`                                                                                           |
| `list_directory` | posix   | `path?` (default `.`); subdirectories end with `/`                                                                                                             |
| `shell`          | posix   | `command` (run as `<shell> -c <command>`), `timeout_ms?` (at most `timeoutMs`)                                                                                 |
| `git`            | posix   | `command` (`status`, `diff`, `log`, `add`, `commit`), `paths?`, `staged?` (diff), `max_count?` (log; default 20, at most 200), `message?` (commit)             |
| `diagnostics`    | lsp     | `path`                                                                                                                                                         |
| `hover`          | lsp     | `path`, `line`, `character` (both from 1)                                                                                                                      |
| `definition`     | lsp     | `path`, `line`, `character` (both from 1); answers `path:line:column`                                                                                          |
| `send_mail`      | mail    | an `OutboundMessage`: `to`, `cc?`, `replyTo?`, `subject?`, `content?`, `payload?`, `attachments?`, `inReplyTo?`, `references?`, `correlationId?`; no other key |

<a id="adapter.tools.path"></a>
**adapter.tools.path** · MUST · ts — A path is relative to `workdir` or absolute.

<a id="adapter.tools.path.inside"></a>
**adapter.tools.path.inside** · MUST · ts — tools-posix and tools-lsp check a path with the kit's `resolveInside`: after symlinks resolve, dangling ones included, it must lie in `workdir`, or the call is refused as outside the working directory, whether or not it exists.

<a id="adapter.tools.lsp.missing-file"></a>
**adapter.tools.lsp.missing-file** · MUST · ts — tools-lsp then refuses a file that does not exist.

<a id="adapter.tools.posix.git-dir"></a>
**adapter.tools.posix.git-dir** · MUST · ts — tools-posix refuses a write inside `.git`.

<a id="adapter.messaging.memory"></a>
**adapter.messaging.memory** · MUST · ts — `messaging-memory` keeps what it sent in `sent`, for tests.

<a id="adapter.messaging.http.send"></a>
**adapter.messaging.http.send** · MUST · rows — `messaging-http`'s `send` POSTs the `OutboundMessage` as JSON to `message.to` when it is an http(s) URL, else to a configured webhook.

<a id="adapter.messaging.http.attachments"></a>
**adapter.messaging.http.attachments** · MUST · rows — `messaging-http` sends each attachment's bytes, read through `ctx.bytes` ([port.messaging.attachment.bytes](../roles/messaging.md#port.messaging.attachment.bytes)), as `{ name, mediaType, data }`, `data` base64.

<a id="adapter.messaging.received-attachment"></a>
**adapter.messaging.received-attachment** · MUST · rows — `messaging-http` and `messaging-mail` put a received attachment's bytes into `blobs` before the message names them, by descriptor.

<a id="adapter.messaging.mail"></a>
**adapter.messaging.mail** · MUST · ts — `messaging-mail` sends by SMTP (nodemailer) and parses MIME (postal-mime).

<a id="adapter.messaging.mail.mime"></a>
**adapter.messaging.mail.mime** · MUST · rows — `messaging-mail` carries ids bare in messages and `<id>` on the wire ([port.messaging.framing](../roles/messaging.md#port.messaging.framing)), attachments as MIME parts both ways, `payload` as a `payload.json` part, `replyTo` as Reply-To.

Why: ids are framed as [port.messaging.framing](../roles/messaging.md#port.messaging.framing) says.

<a id="adapter.messaging.mail.imap"></a>
**adapter.messaging.mail.imap** · MUST · ts — With `imap`, `messaging-mail` polls unseen mail from creation; disposing stops it.

<a id="adapter.messaging.mail.receive"></a>
**adapter.messaging.mail.receive** · MUST · ts — `messaging-mail` has `receive(rawMime)` for push delivery, rejecting with the Failure's message when the inbox refuses the message.

<a id="adapter.messaging.mail.absent"></a>
**adapter.messaging.mail.absent** · MUST · ts — Attachment bytes the run does not hold fail `messaging-mail`'s send `absent` ([blob.bytes.absent](../roles/adapter.md#blob.bytes.absent)).

<a id="adapter.messaging.http.receive.body"></a>
**adapter.messaging.http.receive.body** · MUST · rows — `messaging-http`'s `receive(req)` takes a JSON body: an `InboundMessage`, optionally with a `runId` naming the run it is for, its attachments `{ name, mediaType, data }` with `data` base64.

<a id="adapter.messaging.http.receive.typed"></a>
**adapter.messaging.http.receive.typed** · MUST · rows — A body with a `kind` is a typed message, `{ messageId?, runId, kind, data }`: an `input.answer` or a module's input, from a sender `authenticate` names, its `principal`; 401 from nobody, 400 for another kind.

Why: an answer approves in its sender's name.

<a id="adapter.messaging.resolve-run"></a>
**adapter.messaging.resolve-run** · MUST · rows — A body without a `runId` goes to the run `resolveRun(message)` returns, a synchronous `(message) => RunId | undefined` the application gives.

<a id="adapter.messaging.http.receive.answers"></a>
**adapter.messaging.http.receive.answers** · MUST · rows

| key           | when                                                                                  | answer                                                                         |
| ------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `accepted`    | messaging-http's `receive(req)`, once the message is in that run's inbox              | 202 `{ inputId }`                                                              |
| `bad-body`    | `receive(req)` of a body that is not an `InboundMessage`, or with a malformed `runId` | 400                                                                            |
| `no-run`      | `receive(req)` when neither the body nor `resolveRun` names a run                     | 404                                                                            |
| `unavailable` | `receive(req)` when the inbox is unavailable (its push rejected)                      | 503                                                                            |
| `refused`     | `receive(req)` when the inbox refuses the message                                     | the status and `Problem` that `problemOf` gives its Failure (403 for `denied`) |

<a id="adapter.messaging.input-id.mail"></a>
**adapter.messaging.input-id.mail** · MUST · rows — messaging-mail keys mail the same way as [adapter.messaging.input-id](../roles/messaging.md#adapter.messaging.input-id).

<a id="adapter.messaging.mail.resolve-run"></a>
**adapter.messaging.mail.resolve-run** · MUST · rows — messaging-mail's `resolveRun` is the same function as [adapter.messaging.resolve-run](#adapter.messaging.resolve-run), and required.

<a id="adapter.access.allow-all"></a>
**adapter.access.allow-all** · MUST · rows — access-static's `allowAll`, the default of `@corbits-experimental/core-local` and `@corbits-experimental/core-worker` ([port.access.default](../roles/node.md#port.access.default)), is `{ id: "allow-all", action: "*", resource: "*", decision: "allow" }`, so a decision's `matched` shows the default allowed it.

Why: it is the default of `@corbits-experimental/core-local` and `@corbits-experimental/core-worker` ([port.access.default](../roles/node.md#port.access.default)), so a decision's `matched` shows the default allowed it.

<a id="adapter.access.allow-all.replaced"></a>
**adapter.access.allow-all.replaced** · MUST · unchecked — A policy passed in replaces the default `allowAll`, so a list meant to keep allowing the rest ends with `allowAll`.

<a id="adapter.access.rule"></a>
**adapter.access.rule** · MUST · rows — access-static and access-grants take one rule shape, `AccessRule`, under one option, `rules`:

| field         | meaning                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id?`         | [adapter.access.rule.id](#adapter.access.rule.id)                                                                                                          |
| `principal?`  | the run's `PortContext.principal`, exactly, or `*` for any run that has one ([port.access.principal](protocol.md#port.access.principal)); omitted, any run |
| `agent?`      | an access word pattern matched against the request's `agent`; omitted, `*`                                                                                 |
| `action`      | an access word pattern                                                                                                                                     |
| `resource`    | an access word pattern                                                                                                                                     |
| `decision`    | `allow`, `deny` or `ask`                                                                                                                                   |
| `conditions?` | access-grants only: [adapter.access.grants.conditions](#adapter.access.grants.conditions)                                                                  |
| `expiresAt?`  | access-grants only: ISO 8601 ([adapter.access.grants.expires](#adapter.access.grants.expires))                                                             |

Why: so moving from one to the other is a factory swap.

<a id="adapter.access.rule.id"></a>
**adapter.access.rule.id** · MUST · rows — A rule's `id` is reported in `matched` as `{ grantId: id }`, which the call carries to the port.

<a id="adapter.access.rule.bad-pattern"></a>
**adapter.access.rule.bad-pattern** · MUST · ts — A pattern that is no access word pattern (`tool:lookup_*`) throws at construction, naming the rule and the field, with the `NameRefusal`'s message.

<a id="adapter.access.grants.principal-specific"></a>
**adapter.access.grants.principal-specific** · MUST · rows — access-grants counts a principal named as a literal word for specificity.

<a id="adapter.access.grants.conditions"></a>
**adapter.access.grants.conditions** · MUST · rows — A rule's `conditions` are `time_window: { after, before, timezone }` (`HH:MM`, half-open, crossing midnight when `after > before`), or any other key, which must equal that key of the request's `context`; all must hold.

<a id="adapter.access.grants.expires"></a>
**adapter.access.grants.expires** · MUST · rows — Past its `expiresAt` a rule no longer matches.

<a id="adapter.access.static"></a>
**adapter.access.static** · MUST · rows — `access-static` decides by the first rule that matches, in order; nothing matching is `deny` ([port.access.unmatched](../roles/access.md#port.access.unmatched)).

<a id="adapter.access.grants"></a>
**adapter.access.grants** · MUST · rows — `access-grants` decides by the most specific rule that matches (characters but `*` count, a pattern without `*` most); at equal specificity `deny` beats `ask` beats `allow`; nothing matching is `deny`.

<a id="adapter.access.grants.malformed-condition"></a>
**adapter.access.grants.malformed-condition** · MUST · ts — A malformed condition throws at construction of `access-grants`.

<a id="adapter.access.openfga"></a>
**adapter.access.openfga** · MUST · rows — `access-openfga` decides by OpenFGA `check`: `agent` → `user`, `action` → `object`, `relation` option (default `can_call`).

<a id="adapter.access.openfga.ask"></a>
**adapter.access.openfga.ask** · MUST · rows — `askRelation` makes a denial it holds for `ask`.

<a id="adapter.access.openfga.to-tuple"></a>
**adapter.access.openfga.to-tuple** · MUST · ts — `toTuple` overrides the mapping.

<a id="adapter.access.cedar"></a>
**adapter.access.cedar** · MUST · rows — `access-cedar` decides with `@cedar-policy/cedar-wasm`, each request string an entity id of a configurable type; its README has the mapping and a policy.

<a id="adapter.access.cedar.annotations"></a>
**adapter.access.cedar.annotations** · MUST · rows — `access-cedar` reads `@ask` and `@id` annotations.

<a id="adapter.secrets.memory.entries"></a>
**adapter.secrets.memory.entries** · MUST · ts — `secrets-memory` takes its entries at construction, each with the agents it allows (`"*"`: any).

<a id="adapter.secrets.env.handles"></a>
**adapter.secrets.env.handles** · MUST · ts — The handles of `secrets-env` name environment variables, each with its allowed agents and version.

<a id="adapter.secrets.env.unset"></a>
**adapter.secrets.env.unset** · MUST · ts — To `secrets-env` an unset variable is `not-found`, naming the variable.

<a id="adapter.secrets.infisical.rest"></a>
**adapter.secrets.infisical.rest** · MUST · ts — `secrets-infisical` reads Infisical REST by project, environment and path.

<a id="adapter.secrets.infisical.refused"></a>
**adapter.secrets.infisical.refused** · MUST · ts

| key            | when                                           | answer         |
| -------------- | ---------------------------------------------- | -------------- |
| `unauthorized` | `secrets-infisical` is answered a 401 or a 403 | `unauthorized` |
| `not-found`    | `secrets-infisical` is answered a 404          | `not-found`    |

<a id="adapter.secrets.vault.kv"></a>
**adapter.secrets.vault.kv** · MUST · ts — `secrets-vault` reads Vault KV v2 by mount, path and key, with `X-Vault-Token` and optional namespace.

<a id="adapter.secrets.vault.no-key"></a>
**adapter.secrets.vault.no-key** · MUST · ts — To `secrets-vault` a secret without the key is `not-found`.

<a id="adapter.secrets.seal.crypto"></a>
**adapter.secrets.seal.crypto** · MUST · ts — All four secrets adapters seal through the crypto port they are given.

<a id="adapter.secrets.from-store"></a>
**adapter.secrets.from-store** · MUST · unchecked — All four secrets adapters are over the kit's `createSecretsFromStore`.

<a id="adapter.isolation.inprocess.held"></a>
**adapter.isolation.inprocess.held** · MUST · ts — `isolation-inprocess` holds a key pair and the kit's `heldTools` in this process, for local runs and tests: material held by delivery name.

Why: for local runs and tests.

<a id="adapter.isolation.inprocess.call"></a>
**adapter.isolation.inprocess.call** · MUST · ts — The `tools` of `isolation-inprocess` (given, or read as each sidecar starts) run on `call` with `credential(name)` and the port's context.

<a id="adapter.isolation.inprocess.local-default"></a>
**adapter.isolation.inprocess.local-default** · MUST · unchecked — `isolation-inprocess` is `@corbits-experimental/core-local`'s default isolation.

<a id="adapter.isolation.subprocess.process"></a>
**adapter.isolation.subprocess.process** · MUST · ts — `isolation-subprocess` runs a Bun subprocess per sidecar, the control channel ([sidecar.wire](../common/sidecar.md#sidecar.wire)) on its stdio.

<a id="adapter.isolation.subprocess.reference"></a>
**adapter.isolation.subprocess.reference** · MUST · ts — Without a spec `command` ([sidecar.command](../common/sidecar.md#sidecar.command)) `isolation-subprocess` runs the kit's reference sidecar ([sidecar.reference](protocol.md#sidecar.reference)) with `bun -e`.

<a id="adapter.isolation.docker.run"></a>
**adapter.isolation.docker.run** · MUST · ts — `isolation-docker` is the same supervisor over `docker run -i --rm`, the control channel on the CLI's stdio.

<a id="adapter.isolation.docker.image"></a>
**adapter.isolation.docker.image** · MUST · ts — The `image` of `isolation-docker` defaults to `oven/bun:<this Bun>`, and a spec `image` overrides it.

<a id="adapter.isolation.docker.env-by-name"></a>
**adapter.isolation.docker.env-by-name** · MUST · ts — Env values reach the container by name only (`-e KEY`).

<a id="adapter.isolation.launcher"></a>
**adapter.isolation.launcher** · MUST · ts — Both process adapters are launchers over the kit's `createIsolationFromLauncher`, which does what [sidecar.id.minted](../roles/adapter.md#sidecar.id.minted), [sidecar.adapter.start](../roles/adapter.md#sidecar.adapter.start), [sidecar.adapter.call](../roles/adapter.md#sidecar.adapter.call), [port.isolation.refused](../roles/isolation.md#port.isolation.refused) and [sidecar.adapter.lost](../roles/adapter.md#sidecar.adapter.lost) say.

<a id="adapter.isolation.env.not-inherited"></a>
**adapter.isolation.env.not-inherited** · MUST · ts — Neither process adapter passes on its own environment.

Why: its own environment may hold secrets.

<a id="adapter.isolation.subprocess.env"></a>
**adapter.isolation.subprocess.env** · MUST · ts — Subprocess sidecars get `env` (default only `PATH`) under the spec's own.

<a id="adapter.isolation.docker.network"></a>
**adapter.isolation.docker.network** · MUST · ts — Docker sidecars run with `--network=none` unless `network` says otherwise.

<a id="adapter.isolation.subprocess.timeouts"></a>
**adapter.isolation.subprocess.timeouts** · MUST · unchecked — Subprocess's `helloTimeoutMs` and `stopGraceMs` default to 10 s and 1 s.

<a id="adapter.isolation.docker.timeouts"></a>
**adapter.isolation.docker.timeouts** · MUST · unchecked — Docker waits 30 s for `hello` and 2 s after `stop`.

<a id="adapter.sidecar.tools"></a>
**adapter.sidecar.tools** · MUST · unchecked — A sidecar's tools are the kit's `Tool`s, the same values `createToolsFromHandlers` takes, and read delivered material with `credential(name)` ([sidecar.material.by-name](../common/sidecar.md#sidecar.material.by-name)).

<a id="adapter.sidecar.run"></a>
**adapter.sidecar.run** · MUST · ts — `runSidecar({ tools })` is the whole sidecar side of the control channel for a command of one's own: [sidecar.key](../common/sidecar.md#sidecar.key), [sidecar.hello-first](../common/sidecar.md#sidecar.hello-first), [sidecar.deliver.open](../common/sidecar.md#sidecar.deliver.open), [sidecar.call.run](../common/sidecar.md#sidecar.call.run), [sidecar.call.concurrent](../common/sidecar.md#sidecar.call.concurrent) and [sidecar.stop](../common/sidecar.md#sidecar.stop).

<a id="adapter.sidecar.reference"></a>
**adapter.sidecar.reference** · MUST · ts — The kit's reference sidecar is `runSidecar` with no tools, run from source (`sidecarChildSource`).

Why: so an image needs only Bun.

<a id="adapter.isolation.inprocess.same-handlers"></a>
**adapter.isolation.inprocess.same-handlers** · MUST · ts — `createIsolationInprocess({ crypto, tools })` runs the same handlers as a sidecar's through the same `heldTools`.

<a id="adapter.isolation.inprocess.tools-by-context"></a>
**adapter.isolation.inprocess.tools-by-context** · MUST · ts — The `tools` of `createIsolationInprocess` may be a function of the start's `PortContext`, so each sidecar holds the tools of the director whose run started it.

Why: so each sidecar holds the tools of the director whose run started it.

<a id="adapter.isolation.material.by-name-only"></a>
**adapter.isolation.material.by-name-only** · MUST · ts — Material reaches a handler that asks for it by name, and no log line, error message or result the adapter builds.

<a id="adapter.crypto.webcrypto"></a>
**adapter.crypto.webcrypto** · MUST · ts — `crypto-webcrypto` is the only crypto adapter: WebCrypto Ed25519 and X25519 in the formats of [port.crypto.keys](../roles/crypto.md#port.crypto.keys) and [port.crypto.envelope](../roles/crypto.md#port.crypto.envelope).

<a id="adapter.integrity.sha256.passes"></a>
**adapter.integrity.sha256.passes** · MUST · ts — `integrity-sha256` passes `integrityCases`.

<a id="adapter.blobs.fs.path"></a>
**adapter.blobs.fs.path** · MUST · ts — `blobs-fs` keeps a blob at `<dir>/<runId>/blobs/<blob>`.

<a id="adapter.blobs.fs.put-whole"></a>
**adapter.blobs.fs.put-whole** · MUST · ts — `blobs-fs` streams a put into a file beside its place, synced and renamed into it once whole, so a reader sees it whole and a failed put leaves nothing.

<a id="adapter.blobs.fs.get-span"></a>
**adapter.blobs.fs.get-span** · MUST · unchecked — A get of `blobs-fs` streams the span asked.

<a id="adapter.blobs.fs.delete-only-blobs"></a>
**adapter.blobs.fs.delete-only-blobs** · MUST · ts — On the `dir` of the fs log, lease and inbox, a delete of `blobs-fs` removes only `blobs/`.

<a id="adapter.blobs.sqlite.table"></a>
**adapter.blobs.sqlite.table** · MUST · ts — `blobs-sqlite` keeps a `blobs(run_id, id, bytes)` table, keyed by run and name.

<a id="adapter.blobs.sqlite.put"></a>
**adapter.blobs.sqlite.put** · MUST · ts — A put of `blobs-sqlite` takes the whole blob, then inserts one row.

<a id="adapter.blobs.sqlite.get-span"></a>
**adapter.blobs.sqlite.get-span** · MUST · unchecked — A get of `blobs-sqlite` reads only the span asked.

<a id="adapter.blobs.postgres.table"></a>
**adapter.blobs.postgres.table** · MUST · unchecked — `blobs-postgres` keeps the same table as `blobs-sqlite`, `bytes` a `BYTEA`.

<a id="adapter.blobs.postgres.lock"></a>
**adapter.blobs.postgres.lock** · MUST · unchecked — The migration lock of `blobs-postgres` is 7402116.

<a id="adapter.blobs.write-blob"></a>
**adapter.blobs.write-blob** · MUST · ts — Each blob store salts, hashes and counts a put as it arrives through `writeBlob` ([port.blobs.put.write-blob](protocol.md#port.blobs.put.write-blob)), so every store names a blob alike, and keeps the bytes exactly ([port.blobs.bytes-exact](../roles/blobs.md#port.blobs.bytes-exact)).

<a id="adapter.blobs.passes"></a>
**adapter.blobs.passes** · MUST · ts — Each blob store passes `blobsCases` and `blobsNodeCases` ([port.suites.groups.executor](protocol.md#port.suites.groups.executor), [port.suites.groups.node](protocol.md#port.suites.groups.node)).

<a id="adapter.blobs.memory.copies"></a>
**adapter.blobs.memory.copies** · MUST · ts — A node given no store keeps its blobs in memory ([blob.store.every-node](protocol.md#blob.store.every-node)) with the protocol's `createBlobsMemory()`, which copies bytes in and out, so a caller's later change reaches no blob.

Why: a node given no store keeps its blobs with it ([blob.store.every-node](protocol.md#blob.store.every-node)), and a caller's later change reaches no blob.

<a id="adapter.remote.transport-cases"></a>
**adapter.remote.transport-cases** · MUST · ts — `createRemotePorts` passes the executor group of conformance against a hub on memory adapters through every transport and codec the hub ships (`transportCases` ([wire.transport.suite](protocol.md#wire.transport.suite)), in `tests/hub`).

Why: the protocol may not depend on the hub.

<a id="adapter.remote.failed-append"></a>
**adapter.remote.failed-append** · MUST · unchecked — A failed call throws ([op.remote-error](protocol.md#op.remote-error)); for an append that is the executor's crash-mid-append case (`executor.crash-mid-append`): the executor re-reads the head.

<a id="adapter.inference.failures.http"></a>
**adapter.inference.failures.http** · MUST · rows — A provider adapter on HTTP reads its provider's answer, whichever provider it is, by [adapter.inference.failures](../roles/inference.md#adapter.inference.failures):

| key                | when                                                                          | answer                                                                                                 | code               |
| ------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| `rejected`         | any other status below 500, or an error event of type `invalid_request_error` | `invalid-request`, not retried                                                                         | `invalid-request`  |
| `unauthorized`     | a 401 or 403, or an error of the provider's authentication type               | `unauthorized`, not retried, quoting nothing of the key                                                | `unauthorized`     |
| `context-overflow` | a 400 whose error says the request does not fit the model's context           | `context-overflow`, not retried                                                                        | `context-overflow` |
| `rate-limited`     | a 429, or an error of the provider's rate-limit type                          | `rate-limited`, retryable, after its Retry-After ([adapter.kit.retry-after](#adapter.kit.retry-after)) | `rate-limited`     |
| `server`           | a status of 500 or above, its body JSON or not                                | `provider-error`, retryable                                                                            | `provider-error`   |
| `stream-error`     | any other error event or chunk in a 200 stream                                | `provider-error`, retryable                                                                            | `provider-error`   |
| `truncated`        | a 200 stream that ends, or drops, before its last event                       | `provider-error`, retryable                                                                            | `provider-error`   |
| `malformed`        | a 200 stream whose event data is not JSON                                     | `provider-error`, not retried                                                                          | `provider-error`   |
| `network`          | no answer at all                                                              | `provider-error`, retryable                                                                            | `provider-error`   |

Why: One table for every HTTP provider, so a new provider is rows, not code; the status numbers are this repository's reading of HTTP, where the codes are the role's.

<a id="adapter.inference.anthropic.request"></a>
**adapter.inference.anthropic.request** · MUST · rows — `inference-anthropic` POSTs to `<baseUrl>/v1/messages`, streamed, with `x-api-key` and `anthropic-version: 2023-06-01`: `system`, each turn a message, a cache breakpoint as `cache_control` on the block before it, tools with names encoded, and the options.

<a id="adapter.inference.anthropic.thinking"></a>
**adapter.inference.anthropic.thinking** · MUST · rows — `inference-anthropic` asks a classic model to think as `thinking: { type: "enabled", budget_tokens }`, the budget the effort's share of `maxTokens`, and fails the call `invalid-request` before any request when that budget does not fit under `maxTokens`.

<a id="adapter.inference.anthropic.stream"></a>
**adapter.inference.anthropic.stream** · MUST · rows — `inference-anthropic` reads the Messages stream into one turn: text, tool use (name decoded, arguments the streamed JSON parsed), thinking with its signature, redacted thinking with its data, and usage, cache reads and writes included.

<a id="adapter.inference.anthropic.citations"></a>
**adapter.inference.anthropic.citations** · MUST · rows — `inference-anthropic` keeps each web citation of the reply's text as a `citation` block after the turn's other blocks, one for each passage of a page however often it is cited.

Why: A reader of the turn needs its sources, and only a web citation names one by its address.

<a id="adapter.inference.anthropic.server-tools"></a>
**adapter.inference.anthropic.server-tools** · MUST · rows — `inference-anthropic` leaves the provider's own tool blocks (`server_tool_use`, `web_search_tool_result`, `web_fetch_tool_result`) and their deltas out of the turn.

Why: The provider ran them itself; the run has no call to answer, and their deltas are no error.

<a id="adapter.inference.anthropic.stop-reason"></a>
**adapter.inference.anthropic.stop-reason** · MUST · rows — `inference-anthropic` reads the provider's `stop_reason` as [port.inference.stop-reason](../roles/inference.md#port.inference.stop-reason):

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

<a id="adapter.inference.openai.parallel-results"></a>
**adapter.inference.openai.parallel-results** · MUST · rows — `inference-openai` sends the results of adjacent turns as `tool` messages one after another, and what else those turns hold in one `user` message after them.

Why: Each result of a parallel call is a turn of its own, and the API refuses a `user` message between their `tool` messages.

<a id="adapter.inference.openai.effort"></a>
**adapter.inference.openai.effort** · MUST · rows — `inference-openai` sends an effort as `reasoning_effort`, `max` as `high`, the highest every model takes, and sends no `max_completion_tokens` unless `maxTokens` is given.

<a id="adapter.inference.openai.usage"></a>
**adapter.inference.openai.usage** · MUST · rows — `inference-openai` reads usage from the stream's last chunk: `prompt_tokens` less its cached tokens as input, cached tokens as cache reads, no cache writes, `completion_tokens` as output and its reasoning tokens as thinking.

<a id="adapter.inference.openai.stop-reason"></a>
**adapter.inference.openai.stop-reason** · MUST · rows — `inference-openai` reads the provider's `finish_reason` as [port.inference.stop-reason](../roles/inference.md#port.inference.stop-reason):

| key              | when             | answer                  |
| ---------------- | ---------------- | ----------------------- |
| `stop`           | `stop`           | stopReason `end`        |
| `tool-calls`     | `tool_calls`     | stopReason `tool-use`   |
| `length`         | `length`         | stopReason `max-tokens` |
| `content-filter` | `content_filter` | stopReason `refusal`    |
| `function-call`  | `function_call`  | stopReason `tool-use`   |

<a id="adapter.inference.media.marker"></a>
**adapter.inference.media.marker** · MUST · rows — A provider adapter sends a media block the provider cannot take where it stands, a tool result's media on a provider whose tool results are text, as a text marker naming it, and the media itself after the result.

<a id="adapter.kit.sse-data"></a>
**adapter.kit.sse-data** · MUST · rows — The kit's `sseData` yields each event's `data:` payload as it arrives, however reads split lines or UTF-8: CRLF or LF ends, multi-line payloads joined by LF, `event:` lines and comments skipped, a last unterminated event still yielded.

<a id="adapter.kit.tool-name"></a>
**adapter.kit.tool-name** · MUST · rows — The kit's `toolNameCodec(max)` passes a wire-safe name (`[A-Za-z0-9_-]`) unchanged, encodes any other as `IX_` plus `-XX` per byte of each other character, decodes what it encoded, and refuses `invalid-request` a name over `max`.

<a id="adapter.kit.retry-after"></a>
**adapter.kit.retry-after** · MUST · rows — The kit's `retryAfterMs(header, now)` reads a Retry-After of delay-seconds or an HTTP date as milliseconds from now, and no header, or one that is neither, as no delay.

<a id="adapter.kit.fetch-json"></a>
**adapter.kit.fetch-json** · MUST · rows — The kit's `fetchJson` answers a 2xx with its JSON body, and otherwise fails, quoting nothing of the URL, the headers or the body:

| key            | when                              | answer                                           | code              |
| -------------- | --------------------------------- | ------------------------------------------------ | ----------------- |
| `rejected`     | a 400 or 422                      | `invalid-request`, not retried                   | `invalid-request` |
| `unauthorized` | a 401 or 403                      | `unauthorized`, not retried                      | `unauthorized`    |
| `rate-limited` | a 429                             | `rate-limited`, retryable, after its Retry-After | `rate-limited`    |
| `own-code`     | a status the call's `codes` names | that code, not retried                           |                   |
| `other`        | any other status                  | `provider-error`, retryable at 5xx and 408       | `provider-error`  |
| `unreadable`   | a 2xx whose body is not JSON      | `provider-error`, not retried                    | `provider-error`  |
| `network`      | no answer at all                  | `provider-error`, retryable                      | `provider-error`  |

<a id="adapter.access.cedar.error"></a>
**adapter.access.cedar.error** · MUST · rows — `access-cedar` answers a request its entities or schema make Cedar unable to judge with a `cedar-error` Failure, never a throw.
