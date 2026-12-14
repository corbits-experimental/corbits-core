# Role: adapter

Generated from the rule records. Do not edit. Protocol 0.47.0.

What every adapter keeps, whichever port it implements.

## Contents

- [adapter](#adapter)
- [failure](#failure)
- [port](#port)
- [sidecar](#sidecar)
- [blob](#blob)
- [input](#input)
- [integrity](#integrity)
- [log](#log)

## adapter

<a id="adapter.no-opinion"></a>
**adapter.no-opinion** · MUST · unchecked — An adapter has no opinion about runs, directors or other adapters.

<a id="adapter.convention.factory"></a>
**adapter.convention.factory** · MUST · unchecked — An adapter exports one factory, `create<Port><Name>`, taking one options object (`<Port><Name>Options`), or nothing when it has no options, defaulting to `{}` when every option is optional.

<a id="adapter.convention.factory.returns"></a>
**adapter.convention.factory.returns** · MUST · unchecked — An adapter's factory returns its port; what a caller may use beside the port (a test seam, a receive entry point) is intersected with it, as `Messaging & { sent }`, never a wrapper holding the port.

<a id="adapter.convention.fetch"></a>
**adapter.convention.fetch** · MUST · unchecked — An adapter that calls out over HTTP takes `fetch?: Fetch`, the kit's `(url: string, init?: RequestInit) => Promise<Response>`, defaulting to the global fetch; the global fetch and any shim of it fit.

<a id="adapter.convention.app-owned"></a>
**adapter.convention.app-owned** · MUST · ts — A database or client an app builds (a `bun:sqlite` `Database`, a `postgres` client) is the app's to dispose: the adapters it is passed to never close it.

<a id="adapter.convention.codes"></a>
**adapter.convention.codes** · MUST · unchecked — Any code an adapter produces other than those of [failure.codes](../common/failure.md#failure.codes) is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories), the one place adapter codes are listed.

<a id="adapter.convention.builders"></a>
**adapter.convention.builders** · MUST · unchecked — An adapter builds a Failure with the protocol's `failure`, a failed result with `failed`, and an aborted one with `aborted`.

<a id="adapter.convention.tool-codes"></a>
**adapter.convention.tool-codes** · MUST · unchecked — Any `error.code` a tools adapter sets other than `not-found` is in the "adds" column of [adapter.factories](../reference/adapters.md#adapter.factories) too.

<a id="adapter.convention.secret"></a>
**adapter.convention.secret** · MUST · rows — A key, token or password an adapter is constructed with never appears in a result, a Failure message or an event.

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
**adapter.store.clock** · MUST · rows — The lease and inbox adapters take `clock?: Clock` (the protocol's `() => Date`, [port.clock](../common/port.md#port.clock)), which says when a lease runs out and when a delayed input falls due.

<a id="adapter.sql.tables"></a>
**adapter.sql.tables** · MUST · ts — Each sqlite and postgres adapter creates and owns its own tables.

<a id="adapter.sql.migrate"></a>
**adapter.sql.migrate** · MUST · ts — The postgres adapters migrate on first use, each under its own advisory lock id.

<a id="adapter.store.families"></a>
**adapter.store.families** · MUST · unchecked — The families mix: a jsonl log store with a postgres lease is as valid as one family throughout.

<a id="adapter.listen.memory"></a>
**adapter.listen.memory** · MUST · ts — `listen` ([port.lease.listen](lease.md#port.lease.listen), [port.inbox.listen](inbox.md#port.inbox.listen)) wakes on the change itself in the memory adapters: a push or a delayed input falling due for the inbox, an unfinished release or a lease running out for the lease.

<a id="adapter.listen.polling"></a>
**adapter.listen.polling** · MUST · ts — The fs, sqlite and postgres adapters, which another process may write, listen by polling every 250 ms (`listenByPolling` from the kit), which a spurious wake allows ([port.lease.listen.spurious](lease.md#port.lease.listen.spurious)).

<a id="adapter.sidecar.tools"></a>
**adapter.sidecar.tools** · MUST · unchecked — A sidecar's tools are the kit's `Tool`s, the same values `createToolsFromHandlers` takes, and read delivered material with `credential(name)` ([sidecar.material.by-name](../common/sidecar.md#sidecar.material.by-name)).

<a id="adapter.sidecar.run"></a>
**adapter.sidecar.run** · MUST · ts — `runSidecar({ tools })` is the whole sidecar side of the control channel for a command of one's own: [sidecar.key](../common/sidecar.md#sidecar.key), [sidecar.hello-first](../common/sidecar.md#sidecar.hello-first), [sidecar.deliver.open](../common/sidecar.md#sidecar.deliver.open), [sidecar.call.run](../common/sidecar.md#sidecar.call.run), [sidecar.call.concurrent](../common/sidecar.md#sidecar.call.concurrent) and [sidecar.stop](../common/sidecar.md#sidecar.stop).

<a id="adapter.sidecar.reference"></a>
**adapter.sidecar.reference** · MUST · ts — The kit's reference sidecar is `runSidecar` with no tools, run from source (`sidecarChildSource`).

Why: so an image needs only Bun.

## failure

<a id="failure.codes.owners"></a>
**failure.codes.owners** · MUST · unchecked — An adapter never produces these codes otherwise:

| codes                                                                                                                                                                                                                     | are                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `port-error`, `invalid-output`, `invalid-commands`, `invalid-transition`, `director-error`, `interrupted`, `envelope-lost`, `director-not-found`, `invalid-input`, `unserved-module`, `module-version` and `blobs-absent` | the executor's                                           |
| `unsupported-format` and `unknown-kind`                                                                                                                                                                                   | any reader's                                             |
| `run-ended`, `no-such-run`, `run-exists`, `run-deleted`, `run-busy`, `run-live`, `value-in-use`, `blob-not-held`, `schedule-to-start-exceeded` and `unserved-after-start`                                                 | a node's                                                 |
| `too-large` and `unknown-module`                                                                                                                                                                                          | the executor's and a node's                              |
| `absent`                                                                                                                                                                                                                  | what a port reading bytes a run does not hold fails with |
| `aborted`                                                                                                                                                                                                                 | what any driven op returns for an aborted signal         |

<a id="failure.codes.adapter"></a>
**failure.codes.adapter** · MUST · rows — An adapter uses the other codes for the cases the table names.

<a id="failure.codes.adapter-own"></a>
**failure.codes.adapter-own** · MAY · unchecked — An adapter may add its own codes; [adapter.factories](../reference/adapters.md#adapter.factories) lists those this repository's adapters add.

## port

<a id="port.ops.data-only"></a>
**port.ops.data-only** · MUST · unchecked — Operations never receive ports, a callback into the executor, or the log: data in, data out.

<a id="port.factory.composes"></a>
**port.factory.composes** · MAY · unchecked — A factory that builds an adapter may compose other ports (a secrets adapter built on a `Crypto`).

<a id="port.failure.returned"></a>
**port.failure.returned** · MUST · unchecked — A port never throws for a domain failure; it returns `Failure`.

<a id="port.failure.programming"></a>
**port.failure.programming** · MAY · unchecked — A port may throw for a programming error.

<a id="port.signal.none"></a>
**port.signal.none** · MUST · unchecked — On the log store, lease, inbox and blobs a call without an `AbortSignal` is never aborted.

<a id="port.abort.driven"></a>
**port.abort.driven** · MUST · rows — A driven op whose signal is aborted returns `{ ok: false, error: { code: "aborted", message } }` and never throws, an already aborted one included, so a driven op begins with `if (signal.aborted) return aborted();`.

<a id="port.failed"></a>
**port.failed** · MUST · ts — The protocol exports `failed({ message, code?, retryable?, retryAfterMs? })`: `failure(...)` as a failed result, assignable to every `PortResult`.

<a id="port.requests.schemas"></a>
**port.requests.schemas** · MUST · types

Type: [`AppendRequest`](../../EXPORTS.md), [`ReadRequest`](../../EXPORTS.md), [`HeadRequest`](../../EXPORTS.md), [`ListRunsRequest`](../../EXPORTS.md), [`DeleteRunRequest`](../../EXPORTS.md), [`AcquireRequest`](../../EXPORTS.md), [`RenewRequest`](../../EXPORTS.md), [`ReleaseRequest`](../../EXPORTS.md), [`AbandonedRequest`](../../EXPORTS.md), [`PushRequest`](../../EXPORTS.md), [`PullRequest`](../../EXPORTS.md), [`AckRequest`](../../EXPORTS.md), [`WaitingRequest`](../../EXPORTS.md)

Why: a node receives them over a wire.

<a id="port.requests.counts"></a>
**port.requests.counts** · MUST · rows — In the request types every count is a non-negative integer, and `ttlMs`, `max`, `fromSeq` and a `listRuns` `limit` are at least 1.

Example `parse/shapes.jsonl#a-pull-of-no-items`:

```json
{
  "given": { "shape": "PullRequest", "value": { "runId": "r", "max": 0 } },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="port.ops.signature"></a>
**port.ops.signature** · MUST · unchecked — A driven op is `(input, context, signal) => Promise<PortResult<Output>>`.

<a id="port.ops.context"></a>
**port.ops.context** · MUST · rows — `PortContext = { runId: RunId; intentId: IntentId; key?: string; directorRef: Name; principal?: string; labels?: Labels; parentRunId?: RunId; bytes: BytesReader }` names the call's run and intent, the run's director and, where the run says, who started it, its labels and its parent.

Example `ports/context.jsonl#a-child-run`:

```json
{
  "given": {
    "run": { "log": "pooled-child-run", "length": 1, "events": [] },
    "intentId": "i"
  },
  "answer": {
    "runId": "run-pooled-child",
    "intentId": "i",
    "directorRef": "summariser",
    "parentRunId": "run-pooled"
  }
}
```

<a id="port.ops.context.no-sigs"></a>
**port.ops.context.no-sigs** · MUST · rows — A `PortContext` never names the run's `sigs`.

<a id="port.ops.context.bytes"></a>
**port.ops.context.bytes** · MUST · types

Type: [`BytesReader`](../../EXPORTS.md)

<a id="port.ops.context.key.not-input"></a>
**port.ops.context.key.not-input** · MUST · ts — A module op's idempotency `key` ([port.module.key](executor.md#port.module.key)) is never part of the input.

<a id="port.ops.context.key.may"></a>
**port.ops.context.key.may** · MAY · unchecked — A port may key its own idempotency on `key`, or scope what it serves by `directorRef`.

<a id="port.ops.context.built"></a>
**port.ops.context.built** · MUST · types

Type: [`portContext`](../../EXPORTS.md), [`bytesReader`](../../EXPORTS.md)

<a id="port.ops.output.bytes"></a>
**port.ops.output.bytes** · MUST · ts — A port's output names bytes it hands over with `bytes(source, mediaType)` ([blob.bytes.hand-over](executor.md#blob.bytes.hand-over)).

<a id="port.ops.types"></a>
**port.ops.types** · MUST · types

Type: [`Inference`](../../EXPORTS.md), [`Tools`](../../EXPORTS.md), [`Messaging`](../../EXPORTS.md), [`Access`](../../EXPORTS.md), [`Secrets`](../../EXPORTS.md), [`Isolation`](../../EXPORTS.md)

<a id="port.ops.four-shapes"></a>
**port.ops.four-shapes** · MUST · types — The issued input is what a director issues and the intent records, closed ([command.issue.closed](executor.md#command.issue.closed)); the port input is what the port receives, not closed; the recorded output is what the outcome records.

Type: [`PortIssued`](../../EXPORTS.md), [`PortInput`](../../EXPORTS.md), [`PortOutput`](../../EXPORTS.md), [`RecordedOutput`](../../EXPORTS.md)

<a id="port.ops.issued-same"></a>
**port.ops.issued-same** · MUST · rows — Issued and port input are the same for every op but `inference.complete` and `isolation.deliver`.

Example `ports/hydrate.jsonl#stop-as-issued`:

```json
{
  "given": {
    "port": "isolation",
    "op": "stop",
    "issued": { "sidecarId": "sidecar-1" }
  },
  "answer": { "input": { "sidecarId": "sidecar-1" } }
}
```

<a id="port.ops.recorded-same"></a>
**port.ops.recorded-same** · MUST · unchecked — Output and recorded output are the same for every op but `secrets.seal`.

<a id="port.ops.table"></a>
**port.ops.table** · MUST · rows — `PortOps` is the type of the whole table (its schemas are the `PortOps.*` defs of the JSON Schema, [kind.schema.defs](../common/kind.md#kind.schema.defs)) and `PORT_OPS` the idempotence of each op.

| port        | op         | input                                                                                                                  | output                                                                                   | idempotent |
| ----------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| `inference` | `complete` | `{ source: InferenceSourceRef; turns: Turn[]; tools: ToolDefinition[]; options?: InferenceOptions }` (issued as above) | `{ turn: Turn; usage: TokenUsage; stopReason: StopReason; served?: InferenceSourceRef }` | no         |
| `tools`     | `run`      | `{ call: ToolCall; grants: GrantRef[] }`                                                                               | `{ result: ToolResult }`                                                                 | no         |
| `tools`     | `list`     | `{}`                                                                                                                   | `{ tools: ToolDefinition[] }`                                                            | yes        |
| `messaging` | `send`     | `{ message: OutboundMessage }`                                                                                         | `{ receipt: SendReceipt }`                                                               | no         |
| `access`    | `decide`   | `{ agent: string; action: string; resource: string; context?: Record<string, unknown> }`                               | `{ decision: "allow" \\                                                                  | "deny" \\  | "ask"; matched?: GrantRef[]; reason?: string; request?: unknown }` | yes |
| `secrets`   | `resolve`  | `{ handle: CredentialHandle; agent: string }`                                                                          | `{ credentialId: string; version: string }`                                              | yes        |
| `secrets`   | `seal`     | `{ credentialId; version; recipientPublicKey: string; agent: string }`                                                 | `{ envelope: string; envelopeHash: string }`                                             | yes        |
| `isolation` | `start`    | `{ spec: SidecarSpec }`                                                                                                | `{ sidecarId; publicKey: string }`                                                       | no         |
| `isolation` | `deliver`  | `{ sidecarId; envelope: string; name: string }`                                                                        | `{ envelopeHash: string }`                                                               | yes        |
| `isolation` | `call`     | `{ sidecarId; call: ToolCall; grants: GrantRef[] }`                                                                    | `{ result: ToolResult }`                                                                 | no         |
| `isolation` | `stop`     | `{ sidecarId }`                                                                                                        | `{}`                                                                                     | yes        |

Example `parse/refused.jsonl#an-unknown-op-of-a-kernel-port`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "intent.tools.fly",
    "data": { "intentId": "i", "input": {} }
  },
  "answer": { "refused": { "code": "unknown-kind" } }
}
```

<a id="port.ops.hydrate"></a>
**port.ops.hydrate** · MUST · types

Type: [`hydrateInput`](../../EXPORTS.md), [`Hydration`](../../EXPORTS.md)

<a id="port.ops.hydrate.same"></a>
**port.ops.hydrate.same** · MUST · unchecked — The same log always hydrates to the same input.

Why: whoever reads the log (a person, a replay, a decorator) can tell exactly what a port was sent.

<a id="port.ops.hydrate.inference"></a>
**port.ops.hydrate.inference** · MUST · rows — `inference.complete`, which is not idempotent, reads the run's conversation, which a later compaction rewrites, so only the state as of its intent hydrates it.

Why: A later compaction rewrites the run's conversation, which `inference.complete` reads.

<a id="port.ops.hydrate.idempotent"></a>
**port.ops.hydrate.idempotent** · MUST · rows — An idempotent op reads nothing a later event changes: its issued input, the executor's transient material, and the `PortContext`, whose fields `run.started` fixes.

Example `ports/hydrate.jsonl#idempotent-access-decide-early`:

```json
{
  "given": {
    "port": "access",
    "op": "decide",
    "issued": {
      "agent": "agent:deployer",
      "action": "tool:deploy",
      "resource": "env:prod"
    },
    "run": { "log": "agent-tool-call", "length": 1, "events": [] },
    "envelopes": { "": "sealed" }
  },
  "answer": {
    "input": {
      "agent": "agent:deployer",
      "action": "tool:deploy",
      "resource": "env:prod"
    }
  }
}
```

<a id="port.ops.hydrate.any-state"></a>
**port.ops.hydrate.any-state** · MUST · rows — Any state of the run from its intent on hydrates an idempotent op alike.

Example `ports/hydrate.jsonl#idempotent-access-decide-early`:

```json
{
  "given": {
    "port": "access",
    "op": "decide",
    "issued": {
      "agent": "agent:deployer",
      "action": "tool:deploy",
      "resource": "env:prod"
    },
    "run": { "log": "agent-tool-call", "length": 1, "events": [] },
    "envelopes": { "": "sealed" }
  },
  "answer": {
    "input": {
      "agent": "agent:deployer",
      "action": "tool:deploy",
      "resource": "env:prod"
    }
  }
}
```

<a id="port.ops.hydrate.added"></a>
**port.ops.hydrate.added** · MUST · ts — An op added as idempotent reads nothing a later event changes, and the protocol's tests fail for one that hydrates differently from a later state.

<a id="port.ops.redact"></a>
**port.ops.redact** · MUST · rows — `redactOutcome(port, op, output)` strips `envelope` from a seal output before append.

Example `ports/redact.jsonl#a-seal-output-keeps-its-hash`:

```json
{
  "given": {
    "port": "secrets",
    "op": "seal",
    "output": { "envelope": "secret", "envelopeHash": "h" }
  },
  "answer": { "envelopeHash": "h" }
}
```

<a id="port.ops.transient-of"></a>
**port.ops.transient-of** · MUST · rows — `transientOf(port, op, output)` returns `Partial<{ envelopes: [hash, envelope][] }>`, the pair to remember from a seal output and nothing for any other op.

Example `ports/transient.jsonl#a-seal-output`:

```json
{
  "given": {
    "port": "secrets",
    "op": "seal",
    "output": { "envelope": "sealed", "envelopeHash": "abc" }
  },
  "answer": { "envelopes": [["abc", "sealed"]] }
}
```

<a id="port.shape.turn"></a>
**port.shape.turn** · MUST · rows — `Turn` is one turn of a conversation:

| field     | type             | meaning                                                                                                                  |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `role`    | `"user" \\       | "assistant" \\                                                                                                           | "system"` | who speaks; a tool result is a `user` turn |
| `content` | `ContentBlock[]` | what the turn says, in order                                                                                             |
| `model?`  | string           | the model that wrote an assistant turn, so a request to another provider can tell which provider-specific blocks to keep |
| `at`      | IsoTime          | when the turn was written: by the provider's adapter for a reply, by the director (its cause's `at`) otherwise           |

Example `parse/refused.jsonl#a-turn-appended-whose-data-turn-role-is`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-isolated",
    "seq": 3,
    "id": "run-isolated-e3",
    "at": "2026-11-24T10:01:03.000Z",
    "causationId": "run-isolated-e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "turn.appended",
    "data": {
      "turn": {
        "role": "",
        "content": [{ "type": "text", "text": "List my open invoices." }],
        "at": "2026-11-24T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="port.shape.block"></a>
**port.shape.block** · MUST · rows — `ContentBlock` is one block of a turn, told apart by `type`:

| `type`                   | other fields                                                                                                                | meaning                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `text`                   | `text: string; signature?: string`                                                                                          | prose                                            |
| `thinking`               | `thinking: string; signature?: string`                                                                                      | the model's visible reasoning                    |
| `redacted_thinking`      | `data: string`                                                                                                              | reasoning the provider returns only encrypted    |
| `refusal`                | `reason: string` (not empty)                                                                                                | the model declined                               |
| `image`                  | `source: MediaSource; signature?: string`                                                                                   | an image                                         |
| `audio`                  | `source: MediaSource`                                                                                                       | a sound                                          |
| `video`                  | `source: MediaSource`                                                                                                       | a video                                          |
| `document`               | `source: MediaSource; title?: string; context?: string`                                                                     | a document, with a title and what it is about    |
| `citation`               | `citedText: string; source: { title?: string; uri?: string; documentRef?: { index: number } }; location?: { kind: "page" \\ | "char" \\                                        | "content-block"; start: number; end: number }; textOffset?: { start: number; end: number }` | a passage the reply cites, and where it is                                                                        |
| `safety_rating`          | `blockReason: string` (not empty)                                                                                           | why the provider blocked output                  |
| `code_execution_request` | `id: string; code: string; language?: string; signature?: string`                                                           | code the provider runs on its side               |
| `code_execution_result`  | `requestId: string; status: "ok" \\                                                                                         | "error" \\                                       | "aborted" \\                                                                                | "timeout"; stdout?: string; stderr?: string; returnCode?: number; providerOutcome?: string; abortReason?: string` | what that code did; `requestId` names the request       |
| `tool_call`              | `id: string; name: string; arguments: object; signature?: string`                                                           | the model asks for tool `name`; `id` is its call |
| `tool_result`            | `callId: string; content: (text \\                                                                                          | image \\                                         | audio \\                                                                                    | video \\                                                                                                          | document block)[]; detail?: unknown; isError?: boolean` | a call's result as the model reads it |

<a id="port.shape.block.signature"></a>
**port.shape.block.signature** · MUST · rows — A `signature?` is an opaque provider signature, echoed back verbatim on later turns and never read by the protocol.

<a id="port.shape.media-source"></a>
**port.shape.media-source** · MUST · rows — `MediaSource` is where a media block's content is, told apart by `kind`; `mediaType` is a media type such as `image/png`:

| `kind`           | other fields                                 | meaning                                       |
| ---------------- | -------------------------------------------- | --------------------------------------------- |
| `blob`           | `blob: BlobName; mediaType: MediaType; size` | bytes in the run's blobs, by their descriptor |
| `file-reference` | `mediaType: MediaType; reference: string`    | a file the provider already holds             |
| `url`            | `mediaType: MediaType; url: string`          | content the provider fetches                  |

<a id="port.shape.image-block"></a>
**port.shape.image-block** · MUST · ts — `imageBlock(descriptor)` builds an image block of bytes in the run's blobs, or of `bytes(source, mediaType)` a writer hands over.

<a id="port.shape.media.read"></a>
**port.shape.media.read** · MUST · rows — An inference adapter reads a `blob` source's bytes through `ctx.bytes` when it builds the provider's request (`mediaData`).

<a id="port.shape.result-content.json"></a>
**port.shape.result-content.json** · MUST · ts — An object `ResultContent` ([gate.result-content](../common/gate.md#gate.result-content)) the model reads as JSON text.

<a id="port.shape.tool-call"></a>
**port.shape.tool-call** · MUST · types — A `ToolCall` is a call of tool `name`, `id` naming it in its result.

Type: [`ToolCall`](../../EXPORTS.md)

<a id="port.shape.tool-definition"></a>
**port.shape.tool-definition** · MUST · types — A `ToolDefinition` is a tool as the model sees it; `inputSchema` is a JSON Schema of its `arguments`.

Type: [`ToolDefinition`](../../EXPORTS.md)

<a id="port.shape.inference-options"></a>
**port.shape.inference-options** · MUST · rows — `InferenceOptions` is per request; no other field is accepted:

| field           | type                                                                       | meaning                                               |
| --------------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `maxTokens?`    | integer, at least 1                                                        | the most tokens the reply may hold, thinking included |
| `temperature?`  | number, at least 0                                                         | sampling temperature                                  |
| `thinking?`     | `{ enabled: boolean; budgetTokens?: integer, at least 1 }`, no other field | whether the model thinks first, and within how much   |
| `effort?`       | `"low" \\                                                                  | "medium" \\                                           | "high" \\ | "max"` | how hard the model works, where the provider offers it |
| `systemPrompt?` | string                                                                     | the system prompt                                     |

<a id="port.shape.inbound"></a>
**port.shape.inbound** · MUST · rows — `InboundMessage` is a message that arrived (`input.message`, [input.message.no-kinds](../common/input.md#input.message.no-kinds), [input.principal](node.md#input.principal)):

| field            | type           | meaning                                                |
| ---------------- | -------------- | ------------------------------------------------------ |
| `messageId?`     | message id     | the adapter's id for it                                |
| `from?`          | string         | the sender                                             |
| `to?`            | string[]       | its recipients, where the adapter has them             |
| `cc?`            | string[]       | copied recipients                                      |
| `replyTo?`       | string         | where replies go when not to the sender                |
| `subject?`       | string         | its subject                                            |
| `date?`          | string         | the date the sender gave it, as the adapter carried it |
| `content?`       | string         | its text                                               |
| `payload?`       | object         | structured content                                     |
| `attachments?`   | `Attachment[]` | attached files                                         |
| `inReplyTo?`     | message id     | the message it answers                                 |
| `references?`    | message id[]   | the thread it belongs to, oldest first                 |
| `correlationId?` | string         | an id the sender set to tie it to a conversation       |

<a id="port.shape.message-id"></a>
**port.shape.message-id** · MUST · rows — A message id (`messageId`, `inReplyTo`, `references`) is bare: no `<`, `>` or white space.

Example `parse/refused.jsonl#a-message-id-holding-a-tab`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "input.message",
    "data": { "inputId": "m1", "message": { "messageId": "a\tb" } }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="port.shape.outbound"></a>
**port.shape.outbound** · MUST · rows — `OutboundMessage` is a message to send (`messaging.send`):

| field            | type           | meaning                                 |
| ---------------- | -------------- | --------------------------------------- |
| `to`             | string \\      | string[]                                | its recipients    |
| `cc?`            | string \\      | string[]                                | copied recipients |
| `replyTo?`       | string         | where replies go when not to the sender |
| `subject?`       | string         | its subject                             |
| `content?`       | string         | its text                                |
| `payload?`       | object         | structured content                      |
| `attachments?`   | `Attachment[]` | attached files                          |
| `inReplyTo?`     | message id     | the message it answers                  |
| `references?`    | message id[]   | the thread it belongs to                |
| `correlationId?` | string         | an id a reply will carry back           |

<a id="port.shape.attachment"></a>
**port.shape.attachment** · MUST · rows — `Attachment` is a file in a message: a `BlobDescriptor` with its file name, `{ name: string; blob: BlobName; mediaType: MediaType; size }`.

Example `parse/shapes.jsonl#an-attachment`:

```json
{
  "given": {
    "shape": "Attachment",
    "value": {
      "name": "a.pdf",
      "mediaType": "application/pdf",
      "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "size": 4
    }
  },
  "answer": "accepted"
}
```

<a id="port.shape.send-receipt"></a>
**port.shape.send-receipt** · MUST · rows — `SendReceipt` `{ messageId: message id; status: "delivered" | "queued" }` is what `messaging.send` answers.

Example `parse/refused.jsonl#an-outcome-messaging-send-whose-data-result-output-receipt`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-cancelled",
    "seq": 6,
    "id": "run-cancelled-e6",
    "at": "2026-11-24T10:00:05.000Z",
    "causationId": "run-cancelled-e5",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "outcome.messaging.send",
    "data": {
      "intentId": "send-1",
      "result": {
        "ok": true,
        "output": { "receipt": { "messageId": "", "status": "queued" } }
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="port.module.adapter"></a>
**port.module.adapter** · MUST · types

Type: [`ModuleAdapter`](../../EXPORTS.md), [`ModuleOp`](../../EXPORTS.md)

<a id="port.module.idempotent"></a>
**port.module.idempotent** · MUST · ts — An idempotent op answers a second call with the same `key` as it answered the first.

Why: so that recovery may call it again.

<a id="port.module.key.provider"></a>
**port.module.key.provider** · MUST · unchecked — A provider's idempotency key is `key`.

<a id="port.module.aborted"></a>
**port.module.aborted** · MUST · ts — A module adapter's op answers an aborted signal with the `aborted` Failure.

<a id="port.module.output"></a>
**port.module.output** · MUST · ts — A module adapter's output must fit the op's output shape.

<a id="port.module.checked-ports"></a>
**port.module.checked-ports** · MUST · unchecked — Every node's `ports` (`ExecutorOptions`, `@corbits-experimental/core-local`'s, a worker's) is checked as written by `CheckedPorts`: under a port's name only that port, and under any other name only that module's adapter.

<a id="port.module.checked-ports.refused"></a>
**port.module.checked-ports.refused** · MUST · unchecked — Under `CheckedPorts`, `inferenc: ...`, a plain object, or one module's adapter under another's name does not compile.

<a id="port.module.cases"></a>
**port.module.cases** · MUST · unchecked — `moduleAdapterCases` takes the fixture `ModuleFixture = { module; calls }`, `calls` an input per op the adapter answers without error, and holds an adapter to:

| holds                                                              | rules                                             |
| ------------------------------------------------------------------ | ------------------------------------------------- |
| each op answers its call with an output its shape takes            | [port.module.output](#port.module.output)         |
| each answers an aborted signal with `aborted`                      | [port.module.aborted](#port.module.aborted)       |
| an idempotent op called again with the same `key` answers the same | [port.module.idempotent](#port.module.idempotent) |

<a id="port.cancel.before"></a>
**port.cancel.before** · MUST · rows — A call to the log store, lease, inbox, blobs or crypto that its caller cancelled before the port took it is refused `aborted` and changes nothing.

Why: how a call is cancelled and how the refusal is raised are the language's; the refusal code is what a transcript shows.

<a id="port.cancel.held"></a>
**port.cancel.held** · MUST · rows — A held call (a `pull` waiting with `waitMs`, a `listen`) cancelled while it waits is refused `aborted`.

<a id="port.shared.one-store"></a>
**port.shared.one-store** · MUST · rows — Every handle on one backing of a log store, lease, inbox or blob store is one store: a handle opened before or after a write reads it, and every rule of the port holds across handles.

Why: a node and its executors, or two processes, each open their own handle on one backing.

## sidecar

<a id="sidecar.spec.launch"></a>
**sidecar.spec.launch** · MUST · ts — An isolation adapter interprets `command` or `image` as it launches (a subprocess, a container), and passes `env`.

<a id="sidecar.spec.options"></a>
**sidecar.spec.options** · MUST · ts — Limits and working directories are the adapter's options, not part of the request.

<a id="sidecar.id.minted"></a>
**sidecar.id.minted** · MUST · rows — The adapter mints the `SidecarId`.

<a id="sidecar.adapter.ignores"></a>
**sidecar.adapter.ignores** · MUST · ts — The adapter reads every line of the sidecar's stdout and ignores any that is not one of the messages of [sidecar.wire](../common/sidecar.md#sidecar.wire).

Why: the program inside the sidecar may write there too.

<a id="sidecar.adapter.start"></a>
**sidecar.adapter.start** · MUST · rows — The adapter answers `isolation.start` once `hello` arrives (`start-failed` if it does not within the adapter's own timeout).

<a id="sidecar.adapter.deliver"></a>
**sidecar.adapter.deliver** · MUST · rows — The adapter answers each `isolation.deliver` with the `delivered` or `refused` reply carrying the envelope's hash (a refusal is a `Failure`).

<a id="sidecar.adapter.call"></a>
**sidecar.adapter.call** · MUST · ts — The adapter sends each `isolation.call` as a `call` under an `id` distinct among the calls it has pending on that sidecar and answers it with the `result` carrying that `id`.

<a id="sidecar.adapter.lost"></a>
**sidecar.adapter.lost** · MUST · rows — Once the sidecar has died (exited or closed its stdin without being stopped), the adapter answers every delivery and call, pending or new, with `sidecar-lost`.

<a id="sidecar.adapter.stop"></a>
**sidecar.adapter.stop** · MUST · ts — On `isolation.stop` the adapter sends `stop` and ends the process itself if it has not exited after a grace period.

<a id="sidecar.reference"></a>
**sidecar.reference** · MUST · ts — An adapter given no `command` runs the kit's reference sidecar (`@corbits-experimental/core-adapter-kit`, inside the `image` where there is one), which holds what it opens and runs no tools.

## blob

<a id="blob.bytes.port-read"></a>
**blob.bytes.port-read** · MUST · types — A port reads bytes through its context, `ctx.bytes`.

Type: [`BytesReader`](../../EXPORTS.md)

<a id="blob.bytes.absent"></a>
**blob.bytes.absent** · MUST · rows — Bytes erased or never put fail the read `BytesAbsent`, and the call with code `absent`.

## input

<a id="input.id.encode-colon"></a>
**input.id.encode-colon** · MUST · rows — Whoever keys a kernel input by an id from outside, such as a message's own id, encodes any colon in it (the HTTP and mail messaging adapters percent-encode `%` and `:`).

Why: so legitimate data is never refused for its id.

## integrity

<a id="integrity.door.adapters"></a>
**integrity.door.adapters** · MUST · unchecked — The adapters themselves enforce nothing of the door's rules: the door in front of any of them does.

## log

<a id="log.append.no-secrets.adapters"></a>
**log.append.no-secrets.adapters** · MUST · unchecked — Adapters that receive secret material never return it to the executor, so it cannot reach the log.
