# Reference: adapters

Generated from the rule records. Do not edit. Protocol 0.47.1.

The adapters of this repository and `@corbits-experimental/core-adapter-kit`. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [adapter](#adapter)

## adapter

<a id="adapter.package"></a>
**adapter.package** · MUST · unchecked — One package per adapter under `packages/adapters/<name>`, named `@corbits-experimental/core-adapter-<name>`, depending on `@corbits-experimental/core-protocol` and optionally `@corbits-experimental/core-adapter-kit`, never on another adapter.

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
| `log-store-memory`   | a map in this process                      | [adapter.log-store.memory.frozen](../roles/log-store.md#adapter.log-store.memory.frozen)                                                                                  |
| `log-store-jsonl`    | `<dir>/<runId>/log.jsonl` and `head.json`  | append = write + fsync, then `head.json` (head, committed bytes, token) as the commit record; an append reads `head.json` and only the bytes committed since it last read |
| `log-store-sqlite`   | `bun:sqlite`, a database the app builds    | `events(run_id, seq, id, at, json)` with `UNIQUE(run_id, seq)` and `UNIQUE(run_id, id)` and `log_heads(run_id, token)`; one IMMEDIATE transaction per append              |
| `log-store-postgres` | `postgres` driver, a client the app builds | the same tables; an advisory lock per run serializes appends; migration lock 7402113                                                                                      |

<a id="adapter.log-store.jsonl.forgets"></a>
**adapter.log-store.jsonl.forgets** · MUST · ts — `log-store-jsonl` forgets the ids it has read of a run once that run's terminal event is appended.

<a id="adapter.log-store.jsonl.read"></a>
**adapter.log-store.jsonl.read** · MUST · ts — The one way to read a jsonl log is the adapter's own `read`: `await createLogStoreJsonl({ dir }).read({ runId })` resolves the run's committed events, in order, which `runState.fold` takes as they are.

<a id="adapter.log-store.jsonl.bytes"></a>
**adapter.log-store.jsonl.bytes** · MUST · ts — A reader of its own reads only the first `bytes` bytes of `log.jsonl`, `bytes` being the field of `head.json`: lines past it are a batch whose append did not finish, never part of the log.

Why: a crash between the write and the commit record leaves such a batch.

<a id="adapter.blobs.fs.path"></a>
**adapter.blobs.fs.path** · MUST · ts — `blobs-fs` keeps a blob at `<dir>/<runId>/blobs/<blob>`.

<a id="adapter.blobs.fs.put-whole"></a>
**adapter.blobs.fs.put-whole** · MUST · ts — `blobs-fs` streams a put into a file beside its place, synced and renamed into it once whole, so a reader sees it whole and a failed put leaves nothing.

<a id="adapter.blobs.fs.get-span"></a>
**adapter.blobs.fs.get-span** · MUST · unchecked — A get of `blobs-fs` streams the span asked.

<a id="adapter.blobs.fs.delete-only-blobs"></a>
**adapter.blobs.fs.delete-only-blobs** · MUST · ts — On the `dir` of the fs log, lease and inbox, a delete of `blobs-fs` removes only `blobs/`.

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

<a id="adapter.inference.anthropic.thinking"></a>
**adapter.inference.anthropic.thinking** · MUST · rows — `inference-anthropic` asks a classic model to think as `thinking: { type: "enabled", budget_tokens }`, the budget the effort's share of `maxTokens`, and fails the call `invalid-request` before any request when that budget does not fit under `maxTokens`.

<a id="adapter.inference.openai.effort"></a>
**adapter.inference.openai.effort** · MUST · rows — `inference-openai` sends an effort as `reasoning_effort`, `max` as `high`, the highest every model takes, and sends no `max_completion_tokens` unless `maxTokens` is given.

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
