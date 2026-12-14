# Examples

Each example is one file that teaches one idea, building on the examples
its row names. The examples are grouped in chapters, one folder each,
numbered in reading order (`01-agents` to `16-two-parties`); within a
chapter the examples are numbered from 01, so a new example renumbers only
its own chapter. The four workflow chapters (`03-workflow-steps` to
`06-workflow-code`) are one sequence: read them in order, each example
building on those above it. Read one top to bottom; run it from the
repository root, or from anywhere, by its path:

```sh
bun examples/01-agents/01-hello.ts
```

An example is named by its chapter and file without the extension,
`03-workflow-steps/01-two-steps`, and within its own chapter by its file
alone, `01-two-steps`; the docs and the examples refer to one another this
way.

Every example runs offline and prints the same thing every run: the model is
scripted (`script`, the replies it gives, in order) unless the example is
about a real provider. What a line prints is written beside it, as
`console.log(x); // <what it prints>`, and `bun test tests/examples` runs
every example and checks its output against those comments.

## 01-agents

| file                                                                           | the one idea                                                                   | builds on              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------- |
| [01-hello.ts](01-agents/01-hello.ts)                                           | `defineAgent` describes an agent, `runLocal` runs it                           |                        |
| [02-a-tool.ts](01-agents/02-a-tool.ts)                                         | `defineTool`: one tool value, given to the agent and to the run                | `01-hello`             |
| [03-a-tool-fails.ts](01-agents/03-a-tool-fails.ts)                             | a throwing tool is an `isError` result; `toolResults` reads them               | `02-a-tool`            |
| [04-tools-from-the-port.ts](01-agents/04-tools-from-the-port.ts)               | an agent with no `tools` offers what the tools port lists                      | `02-a-tool`            |
| [05-a-conversation.ts](01-agents/05-a-conversation.ts)                         | `conversation: "open"`: `send` a message, `run` until answered                 | `01-hello`             |
| [06-structured-io.ts](01-agents/06-structured-io.ts)                           | a JSON payload in, a JSON reply parsed out; `textOf` a turn                    | `01-hello`             |
| [07-inference-options.ts](01-agents/07-inference-options.ts)                   | `inference` options, read from the log; `usage.bySource`                       | `01-hello`             |
| [08-a-real-provider.ts](01-agents/08-a-real-provider.ts)                       | a provider adapter as `ports.inference` (needs a key)                          | `01-hello`             |
| [09-two-models.ts](01-agents/09-two-models.ts)                                 | `source.sourceId` and `createInferenceRouted`                                  | `07-inference-options` |
| [10-streaming.ts](01-agents/10-streaming.ts)                                   | `onDelta` hears a reply as it streams                                          | `07-inference-options` |
| [11-retries.ts](01-agents/11-retries.ts)                                       | a retryable model failure: `retry` waits and asks again                        | `01-hello`             |
| [12-compaction.ts](01-agents/12-compaction.ts)                                 | `compactAtTokens`: a summary replaces the conversation                         | `05-a-conversation`    |
| [12-compaction-on-a-cold-cache.ts](01-agents/12-compaction-on-a-cold-cache.ts) | `before` returns `compact`: a policy asks for a summary when the cache is cold | `12-compaction`        |
| [13-max-turns.ts](01-agents/13-max-turns.ts)                                   | `maxTurns` fails a model that never stops                                      | `02-a-tool`            |

## 02-people-in-the-loop

| file                                                                                     | the one idea                                                         | builds on                                            |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| [01-ask-a-person.ts](02-people-in-the-loop/01-ask-a-person.ts)                           | a `pending` tool result opens an answer gate; `answer` it            | `01-agents/02-a-tool`, `01-agents/05-a-conversation` |
| [02-choices-and-an-attachment.ts](02-people-in-the-loop/02-choices-and-an-attachment.ts) | the tool shapes the `request`; an answer carries an image            | `01-ask-a-person`                                    |
| [03-approval.ts](02-people-in-the-loop/03-approval.ts)                                   | access says `ask`: approve a call, or deny it with a reason          | `01-ask-a-person`                                    |
| [04-policy.ts](02-people-in-the-loop/04-policy.ts)                                       | access-grants allows one tool, denies another; undeclared is refused | `03-approval`                                        |
| [05-cancel.ts](02-people-in-the-loop/05-cancel.ts)                                       | `watch` a run, `cancel` it while a tool works; `signal` aborts       | `01-ask-a-person`                                    |

## 03-workflow-steps

| file                                                                   | the one idea                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [01-two-steps.ts](03-workflow-steps/01-two-steps.ts)                   | `run` steps in order: `after`, and `input` selectors with `from`                                              |
| [02-a-tool-step.ts](03-workflow-steps/02-a-tool-step.ts)               | `tool`: a step that calls a tool, no model                                                                    |
| [03-fan-out.ts](03-workflow-steps/03-fan-out.ts)                       | steps that read nothing of each other run at once; `object` joins their outputs                               |
| [04-a-compute-step.ts](03-workflow-steps/04-a-compute-step.ts)         | `compute`: a function between two agents, its answer on the record; the workflow's `output`                   |
| [05-a-conditional-step.ts](03-workflow-steps/05-a-conditional-step.ts) | `when` skips a step, recording `step.skipped`; `equals` and `literal`                                         |
| [06-a-branch.ts](03-workflow-steps/06-a-branch.ts)                     | a branch: a `when` heads each arm, the skipped arm's steps carry `by`, `firstOf` meets the arms               |
| [07-a-reply-of-a-shape.ts](03-workflow-steps/07-a-reply-of-a-shape.ts) | the two shapes: `accepts` for the input, `returns` for a step's output; a misfit fails, a bad path is refused |

## 04-workflow-failure

| file                                                                                             | the one idea                                                                                                             |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| [01-retry-then-fall-back.ts](04-workflow-failure/01-retry-then-fall-back.ts)                     | a step's `retry`, then `onFailure` routes its failure to a handler                                                       |
| [02-send-a-message.ts](04-workflow-failure/02-send-a-message.ts)                                 | `send` through the messaging port; a handler reads `steps.<id>.error` and `steps.<id>.input`                             |
| [03-compensate-then-fail.ts](04-workflow-failure/03-compensate-then-fail.ts)                     | `compensate` runs a cleanup step, and the run still fails with the step's own error and code                             |
| [04-a-step-after-several.ts](04-workflow-failure/04-a-step-after-several.ts)                     | a step after several runs once all settled, none lost to a failure, one completed: an unpaid order does not ship         |
| [05-what-the-workflow-must-produce.ts](04-workflow-failure/05-what-the-workflow-must-produce.ts) | a declared `output` fails work that skipped a step it needs, saying why                                                  |
| [06-refused-before-anything-runs.ts](04-workflow-failure/06-refused-before-anything-runs.ts)     | refused before anything runs: a step that can never run, an output that may be missing, a cycle, an unhandled error read |

## 05-workflow-time-and-events

| file                                                                                                           | the one idea                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [01-a-loop.ts](05-workflow-time-and-events/01-a-loop.ts)                                                       | `loop`: a child runs until `while` stops, `carry` makes the next input                                           |
| [02-one-step-per-item.ts](05-workflow-time-and-events/02-one-step-per-item.ts)                                 | `map`: a step per item of a list known only at run time, `concurrency` at once, `tolerate` a failure             |
| [03-approve-mid-workflow.ts](05-workflow-time-and-events/03-approve-mid-workflow.ts)                           | a tool step whose tool answers `pending` waits for a person (`02-people-in-the-loop/01-ask-a-person`)            |
| [04-workflow-of-workflows.ts](05-workflow-time-and-events/04-workflow-of-workflows.ts)                         | a workflow as a step; the report's `gates` hold a grandchild's                                                   |
| [05-a-wait-and-a-deadline.ts](05-workflow-time-and-events/05-a-wait-and-a-deadline.ts)                         | `wait` until a time the input names, and `timeoutMs`; `virtualTime` drives time                                  |
| [06-a-person-or-a-deadline.ts](05-workflow-time-and-events/06-a-person-or-a-deadline.ts)                       | `race`: an editor's answer against a day's wait; the loser is cancelled, the steps after branch on `winner`      |
| [07-a-workflow-that-charges-and-waits.ts](05-workflow-time-and-events/07-a-workflow-that-charges-and-waits.ts) | a module (`12-modules/01-notes`) in a workflow: `call` an op, here with `retry`, and `receive` one of its inputs |
| [08-the-receipt-for-this-charge.ts](05-workflow-time-and-events/08-the-receipt-for-this-charge.ts)             | `receive` with an `input`: its `where` takes the receipt of its own charge                                       |
| [09-whichever-event-comes-first.ts](05-workflow-time-and-events/09-whichever-event-comes-first.ts)             | two `receive`s raced: shipped or withdrawn, the withdrawal refunded on its arm                                   |

## 06-workflow-code

| file                                                                                        | the one idea                                                                                                                   |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [01-a-function-in-rust.ts](06-workflow-code/01-a-function-in-rust.ts)                       | `wasm`: the compute of `03-workflow-steps/04-a-compute-step` in Rust, the same log; a library that imports more is refused     |
| [02-a-function-that-never-returns.ts](06-workflow-code/02-a-function-that-never-returns.ts) | a wasm function that never returns runs out of fuel: the step fails `compute-function`                                         |
| [03-a-stored-workflow.ts](06-workflow-code/03-a-stored-workflow.ts)                         | `loadWorkflow`: a workflow as JSON, the same hash as in code; a document naming what the registry lacks refused                |
| [04-an-order.ts](06-workflow-code/04-an-order.ts)                                           | an order end to end: Rust validates, an agent drafts, a person reviews, a charge, its receipt by a deadline, each channel told |
| [05-an-order-as-a-document.ts](06-workflow-code/05-an-order-as-a-document.ts)               | `04-an-order`'s order as JSON, less validate's `returns`: the same output; an op the registry lacks refused                    |

## 07-durability-and-audit

| file                                                                                                     | the one idea                                                                               | builds on                                                          |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [01-the-log-is-the-run.ts](07-durability-and-audit/01-the-log-is-the-run.ts)                             | the state is `runState.fold` over the run's events                                         | `01-agents/02-a-tool`                                              |
| [02-replay-from-a-file.ts](07-durability-and-audit/02-replay-from-a-file.ts)                             | replay a jsonl log with only `@corbits-experimental/core-protocol`                         | `01-the-log-is-the-run`                                            |
| [03-read-a-skip-without-the-director.ts](07-durability-and-audit/03-read-a-skip-without-the-director.ts) | a log holding `step.skipped`, folded with the protocol alone as in `02-replay-from-a-file` | `03-workflow-steps/05-a-conditional-step`, `02-replay-from-a-file` |
| [04-survive-a-crash.ts](07-durability-and-audit/04-survive-a-crash.ts)                                   | a run on sqlite outlives a runtime disposed mid-call                                       | `01-the-log-is-the-run`                                            |
| [05-rewind-a-conversation.ts](07-durability-and-audit/05-rewind-a-conversation.ts)                       | `fork` a run from a prefix of its log, then go another way                                 | `01-agents/05-a-conversation`, `01-the-log-is-the-run`             |
| [06-who-answered-and-what-it-cost.ts](07-durability-and-audit/06-who-answered-and-what-it-cost.ts)       | `answers` and `totalUsage`: who answered and the cost, from the log                        | `02-people-in-the-loop/01-ask-a-person`, `01-the-log-is-the-run`   |

## 08-swapping-adapters

| file                                                                                  | the one idea                                                                         | builds on                                                               |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [01-swap-the-stores.ts](08-swapping-adapters/01-swap-the-stores.ts)                   | `ports: { logStore, lease, inbox }`: any adapters, mixed families                    | `01-agents/01-hello`                                                    |
| [02-write-an-adapter.ts](08-swapping-adapters/02-write-an-adapter.ts)                 | an access adapter of your own, checked anywhere with `runCases`                      | `02-people-in-the-loop/03-approval`                                     |
| [03-decorate-a-port.ts](08-swapping-adapters/03-decorate-a-port.ts)                   | a port that wraps another: log and redact inference requests                         | `01-agents/01-hello`                                                    |
| [04-mcp-tools.ts](08-swapping-adapters/04-mcp-tools.ts)                               | `tools-mcp`: the tools of an MCP server over stdio                                   | `01-agents/04-tools-from-the-port`                                      |
| [05-a-coding-agent.ts](08-swapping-adapters/05-a-coding-agent.ts)                     | `tools-posix` in a directory; access asks before `shell`                             | `01-agents/04-tools-from-the-port`, `02-people-in-the-loop/03-approval` |
| [06-secrets-in-a-sandbox.ts](08-swapping-adapters/06-secrets-in-a-sandbox.ts)         | `isolation` + a credential: one tool, run in a subprocess sidecar that reads its key | `01-agents/02-a-tool`                                                   |
| [07-a-message-from-outside.ts](08-swapping-adapters/07-a-message-from-outside.ts)     | `messaging-http`: a posted message continues an open conversation                    | `01-agents/05-a-conversation`                                           |
| [08-a-sandboxed-coding-agent.ts](08-swapping-adapters/08-a-sandboxed-coding-agent.ts) | `posixTools` served by a subprocess sidecar: the coding tools, isolated              | `05-a-coding-agent`, `06-secrets-in-a-sandbox`                          |

## 09-a-hub-and-workers

| file                                                                      | the one idea                                                                                               | builds on                                                                      |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [01-hub-and-worker.ts](09-a-hub-and-workers/01-hub-and-worker.ts)         | a hub on sqlite and a worker, through `@corbits-experimental/core-client`: start, wait, approve, read back | `02-people-in-the-loop/03-approval`, `08-swapping-adapters/01-swap-the-stores` |
| [02-two-workers.ts](09-a-hub-and-workers/02-two-workers.ts)               | workers holding different directors share one hub; `actor` says which ran                                  | `01-hub-and-worker`                                                            |
| [03-websocket-and-cbor.ts](09-a-hub-and-workers/03-websocket-and-cbor.ts) | a hub serving the binding over WebSocket too; a worker that dials it and encodes in CBOR                   | `01-hub-and-worker`                                                            |

## 10-under-the-hood

| file                                                                   | the one idea                                                                                      | builds on                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [01-a-director-by-hand.ts](10-under-the-hood/01-a-director-by-hand.ts) | a `Director` without the SDK: a pure `decide`                                                     | `01-agents/01-hello`                                              |
| [02-a-director-in-rust.ts](10-under-the-hood/02-a-director-in-rust.ts) | `defineDirector`: a whole `decide` (`01-a-director-by-hand`) in Rust; a panic is `director-error` | `06-workflow-code/01-a-function-in-rust`, `01-a-director-by-hand` |
| [03-drive-the-executor.ts](10-under-the-hood/03-drive-the-executor.ts) | `createExecutor`, `startRun` and `serveDuties`: what `@corbits-experimental/core-local` does      | `03-workflow-steps/01-two-steps`, `01-a-director-by-hand`         |

## 11-integrity

| file                                                                          | the one idea                                                                                              | builds on                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [01-a-signed-log.ts](11-integrity/01-a-signed-log.ts)                         | the hub's door chains and signs every event with the node's one key, the worker holding none; `verifyLog` | `09-a-hub-and-workers/01-hub-and-worker`                      |
| [02-signed-inputs.ts](11-integrity/02-signed-inputs.ts)                       | a signed message, checked by an inbox decorator with the same `Proof`: no protocol change                 | `08-swapping-adapters/03-decorate-a-port`, `01-a-signed-log`  |
| [03-another-integrity-scheme.ts](11-integrity/03-another-integrity-scheme.ts) | an `IntegrityScheme` of your own (an HMAC chain), plugged in and checked with `runCases`                  | `08-swapping-adapters/02-write-an-adapter`, `01-a-signed-log` |

## 12-modules

| file                                                                      | the one idea                                                                                  | builds on                                                                               |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [01-notes.ts](12-modules/01-notes.ts)                                     | `defineModule` with one event: kinds of your own in the log, read back as lists               | `10-under-the-hood/01-a-director-by-hand`                                               |
| [02-a-module-op-as-a-tool.ts](12-modules/02-a-module-op-as-a-tool.ts)     | `asTool`: a module's op as a model's tool, served by the adapter under the module's name      | `01-agents/04-tools-from-the-port`, `01-notes`                                          |
| [03-a-module-by-hand.ts](12-modules/03-a-module-by-hand.ts)               | typed handles in a hand-written director; an idempotent op survives a crash, charged once     | `07-durability-and-audit/04-survive-a-crash`, `10-under-the-hood/01-a-director-by-hand` |
| [04-read-without-the-module.ts](12-modules/04-read-without-the-module.ts) | `readRun` without the module: the same kernel state, and `unknown`; a missing adapter's error | `01-notes`                                                                              |

## 13-who-a-run-is-for

| file                                                                               | the one idea                                                                                                | builds on                                                                                           |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [01-labels-reach-a-tool.ts](13-who-a-run-is-for/01-labels-reach-a-tool.ts)         | `principal` and `labels` start a run, reach its children and every port call: a tool reads them             | `01-agents/03-a-tool-fails`                                                                         |
| [02-pinning-across-a-deploy.ts](13-who-a-run-is-for/02-pinning-across-a-deploy.ts) | a run waiting under version 1 finishes on it after version 2 ships, kept in `previous`; new runs start on 2 | `05-workflow-time-and-events/03-approve-mid-workflow`, `07-durability-and-audit/04-survive-a-crash` |
| [03-two-tenants-one-hub.ts](13-who-a-run-is-for/03-two-tenants-one-hub.ts)         | `authenticate` identifies the caller with a `scope`: each tenant starts and sees only its own runs          | `09-a-hub-and-workers/01-hub-and-worker`, `01-labels-reach-a-tool`                                  |

## 14-opening-up-the-agent

| file                                                                                       | the one idea                                                                                  | builds on                                                                               |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [01-retrieve-before-each-call.ts](14-opening-up-the-agent/01-retrieve-before-each-call.ts) | `before` holds each model request on a module op and shows what it found                      | `01-agents/05-a-conversation`, `12-modules/02-a-module-op-as-a-tool`                    |
| [02-what-the-model-is-shown.ts](14-opening-up-the-agent/02-what-the-model-is-shown.ts)     | a message's sender and subject by default; `show` for a module's input; an op tool's `result` | `08-swapping-adapters/07-a-message-from-outside`, `12-modules/02-a-module-op-as-a-tool` |
| [03-a-handoff-with-extend.ts](14-opening-up-the-agent/03-a-handoff-with-extend.ts)         | `extend`: a layer hands the conversation from one agent to another                            | `01-agents/05-a-conversation`, `12-modules/01-notes`                                    |
| [04-a-budget-that-asks.ts](14-opening-up-the-agent/04-a-budget-that-asks.ts)               | `before` asks a person past a limit in `config`; the answer records a raise and goes on       | `02-people-in-the-loop/01-ask-a-person`, `01-retrieve-before-each-call`                 |
| [05-a-check-before-done.ts](14-opening-up-the-agent/05-a-check-before-done.ts)             | `after` holds a reply on a module op that checks it, and shows the model a note when it fails | `01-retrieve-before-each-call`, `12-modules/02-a-module-op-as-a-tool`                   |

## 15-large-payloads-and-erasure

| file                                                                                                     | the one idea                                                                                                                                   | builds on                                                                   |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [01-a-large-input.ts](15-large-payloads-and-erasure/01-a-large-input.ts)                                 | a blob store takes a payload too large for an event: the log keeps its name; none given, one in memory                                         | `01-agents/01-hello`, `08-swapping-adapters/01-swap-the-stores`             |
| [02-erase-a-signed-log.ts](15-large-payloads-and-erasure/02-erase-a-signed-log.ts)                       | `erase` deletes a run's blobs: its signed log is unchanged, still verifies, and reads absent                                                   | `11-integrity/01-a-signed-log`                                              |
| [03-a-log-moved-without-its-blobs.ts](15-large-payloads-and-erasure/03-a-log-moved-without-its-blobs.ts) | a log copied without its blobs is refused `blobs-absent`, nothing written; once they follow, it runs on                                        | `08-swapping-adapters/01-swap-the-stores`, `01-a-large-input`               |
| [04-erase-one-message.ts](15-large-payloads-and-erasure/04-erase-one-message.ts)                         | `erase(runId, values)` on a live run: refused while the state holds a turn, erased once a `turn.compacted` replaces it, and the run answers on | `02-erase-a-signed-log`, `14-opening-up-the-agent/03-a-handoff-with-extend` |
| [05-an-image-through-a-run.ts](15-large-payloads-and-erasure/05-an-image-through-a-run.ts)               | `bytes(source, mediaType)` hands an image to a run: its events name it `{ blob, mediaType, size }`, and a reader takes a range                 | `02-people-in-the-loop/02-choices-and-an-attachment`, `01-a-large-input`    |

## 16-two-parties

| file                                                          | the one idea                                                                                                                                                                                                                                                                                                                                                      | builds on                                                                                                                           |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [01-a-party-request.ts](16-two-parties/01-a-party-request.ts) | a party identified by its hybrid card signs a request, pinned to a director's version, and an approval in `sigs`; the door is `authenticate` and refuses another version; a reader of the export checks who asked, erased or not; a replay is refused, after the run is deleted too; new keys are a new party id in Globex's table, and the dropped id is refused | `11-integrity/01-a-signed-log`, `13-who-a-run-is-for/03-two-tenants-one-hub`, `15-large-payloads-and-erasure/02-erase-a-signed-log` |

## 17-children-by-name

| file                                                                                                   | the one idea                                                                                                                                   | builds on                                                               |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [01-a-child-in-a-pool.ts](17-children-by-name/01-a-child-in-a-pool.ts)                                 | a step names a child it does not hold, `{ ref }` in a `pool`: only a worker whose credential lists the pool runs it                            | `09-a-hub-and-workers/02-two-workers`, `03-workflow-steps/01-two-steps` |
| [02-a-pool-chosen-at-run-time.ts](17-children-by-name/02-a-pool-chosen-at-run-time.ts)                 | a pool read from the input is asked of access as `director:<ref>@<pool>`: allowed, asked of a person, or denied                                | `02-people-in-the-loop/03-approval`, `01-a-child-in-a-pool`             |
| [03-a-director-as-a-tool.ts](17-children-by-name/03-a-director-as-a-tool.ts)                           | `asTool` of a director: a call waits for the child's end, or is answered with its run id and hears the end later                               | `12-modules/02-a-module-op-as-a-tool`, `01-agents/05-a-conversation`    |
| [04-who-serves-what.ts](17-children-by-name/04-who-serves-what.ts)                                     | `POST /work/directors`: what each executor that claimed serves, in which pools, and why a claim was refused                                    | `01-a-child-in-a-pool`                                                  |
| [05-a-start-deadline.ts](17-children-by-name/05-a-start-deadline.ts)                                   | `scheduleToStartMs` fails a child no executor takes in time; `lingerMs` keeps a lease for a conversation's next message                        | `01-a-child-in-a-pool`, `01-agents/05-a-conversation`                   |
| [06-a-child-reopened-on-earlier-turns.ts](17-children-by-name/06-a-child-reopened-on-earlier-turns.ts) | a child opens from `{ content, conversation }` as a root run does, so a parent re-opens a worker on earlier turns, at the cost of copying them | `03-workflow-steps/01-two-steps`, `01-agents/05-a-conversation`         |
