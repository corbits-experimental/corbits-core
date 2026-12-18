# Reference: protocol

Generated from the rule records. Do not edit. Protocol 0.47.1.

`@corbits-experimental/core-protocol`, its tooling and its conformance harness. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [Procedures](#procedures)
  - [exec.run](#exec.run)
  - [node-task.drive](#node-task.drive)
- [fixture](#fixture)
- [port](#port)
- [scenario](#scenario)
- [child](#child)
- [director-version](#director-version)
- [id](#id)
- [name](#name)
- [proto](#proto)
- [run](#run)

## Procedures

| procedure                           | what it does                                                                                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [exec.run](#exec.run)               | One possible implementation of `run(runId)`: it takes one run as far as it can go now, in these steps; the step order binds no other executor. |
| [node-task.drive](#node-task.drive) | The reference node runs each task as a pure verdict over facts and a driver, the one place that calls the stores for it.                       |

### exec.run

<a id="exec.run"></a>
**exec.run** · MUST · rows — One possible implementation of `run(runId)`: it takes one run as far as it can go now, in these steps; the step order binds no other executor.

1. Read the run's state from the log, or from the state kept of the run.

   <a id="exec.cycle.read"></a>
   **exec.cycle.read** · MUST · ts — The executor reads the run's state (`readState`, from the state it kept of the run if it kept one).

   [exec.cycle.no-log](../roles/executor.md#exec.cycle.no-log) · MUST · rows — A log with no `run.started` is `idle` at head 0.

   [exec.cycle.format](../roles/executor.md#exec.cycle.format) · MUST · ts — An event of a format the executor does not know is `refused`, `unsupported-format`: nothing is written and no lease is taken.

   [exec.cycle.blobs-absent](../roles/executor.md#exec.cycle.blobs-absent) · MUST · ts — A run that has not ended whose state holds a value the executor's blob store does not hold (none is held with no blob store) is `refused`, `blobs-absent` ([reading.absent.not-driven](../roles/executor.md#reading.absent.not-driven)): nothing is written and no lease is taken.

   [exec.cycle.blobs-absent.message](../roles/executor.md#exec.cycle.blobs-absent.message) · MUST · ts — The `blobs-absent` message names each such value's seq, path and blob.

   [exec.cycle.absent.unheld](../roles/executor.md#exec.cycle.absent.unheld) · MUST · unchecked — An absent value the state does not hold was erased once nothing needed it and is read as absent.

   [exec.cycle.absent.ended](../roles/executor.md#exec.cycle.absent.ended) · MUST · ts — An ended run reads as it is, absent values and all.

   | if                                                         | answer                                          |
   | ---------------------------------------------------------- | ----------------------------------------------- |
   | the log holds no `run.started`                             | `idle` at head 0                                |
   | an event of a format the executor does not know            | `refused` `unsupported-format`, nothing written |
   | a run not ended holds a value its blob store does not hold | `refused` `blobs-absent`, nothing written       |

2. Resolve the director and the hash the run is under, and fold the run with its modules.

   [exec.resolve](../roles/executor.md#exec.resolve) · MUST · unchecked — The executor resolves `run.started.directorRef` and the hash the run is under with `directors`, and folds the run with the director's modules.

   [exec.resolve.unresolved](../roles/executor.md#exec.resolve.unresolved) · MUST · rows — A run that resolves to `undefined` and has not ended is `unresolved`: nothing is written and no lease is taken.

   [exec.resolve.unserved-module](../roles/executor.md#exec.resolve.unserved-module) · MUST · ts — A director that carries a module none of `ports` serves (no adapter under its name, or one without an op the module has) is `refused`, with a `refusal` Failure coded `unserved-module`: nothing is written and no lease is taken.

   [exec.resolve.unserved-module.message](../roles/executor.md#exec.resolve.unserved-module.message) · MUST · ts — The `unserved-module` message is the sentence a node throws when it is built with such a director: `director "order" uses payments@1, and no "payments" adapter was given`.

   [exec.resolve.fail-unresolved](../roles/executor.md#exec.resolve.fail-unresolved) · MUST · rows — An executor given `failUnresolved`, which says of the run's ref that no version of it is held, instead fails the run once it has fenced (step 4), in one batch that decides nothing else ([log.append.cause-batch.unresolved](../roles/executor.md#log.append.cause-batch.unresolved)).

   [exec.resolve.fail-unresolved.batch](../roles/executor.md#exec.resolve.fail-unresolved.batch) · MUST · rows — That batch is `run.failed` with code `director-not-found`, caused by `run.started`, preceded on a log that is only `run.started` by `director.resolved` with an empty `directorHash`.

   | if                                                                                  | answer                                          |
   | ----------------------------------------------------------------------------------- | ----------------------------------------------- |
   | the ref resolves to nothing and the run has not ended                               | `unresolved`, nothing written                   |
   | the director carries a module no port serves, or one not reading a declared version | `refused` `unserved-module` or `module-version` |

3. Acquire the run's lease; renew it while held; release it on return.

   [exec.lease.busy](../roles/executor.md#exec.lease.busy) · MUST · rows — The executor acquires the run's lease as `executorId`; held by another, it returns `busy`.

   [exec.lease.renew](../roles/executor.md#exec.lease.renew) · MUST · rows — The executor renews the lease while it holds it.

   [exec.lease.release](../roles/executor.md#exec.lease.release) · MUST · ts — The executor releases the lease on return: clean when the cycle ended `done` or `idle` and no append it made was answered `owed`, `unfinished` otherwise.

   [exec.lease.unconfirmed](../roles/executor.md#exec.lease.unconfirmed) · MUST · rows — A lease whose release the store did not confirm (it could not be reached, or a renewal could not be confirmed) is renewed by its lease on the executor's next `run` of that run before it acquires anew.

   | if                               | answer |
   | -------------------------------- | ------ |
   | another executor holds the lease | `busy` |

4. Fence with an empty append, then read on from the state already read.

   [log.append.fencing.first](../roles/executor.md#log.append.fencing.first) · MUST · rows — An executor sends a fencing append right after it acquires a lease, so the previous holder is fenced out before the new one has anything to write.

   [exec.fence.lost](../roles/executor.md#exec.fence.lost) · MUST · ts — Its fence refused, the executor returns `lost` having written nothing.

   <a id="exec.fence.reads-on"></a>
   **exec.fence.reads-on** · MUST · ts — Having fenced, the executor reads on from step 1's state.

   | if                            | answer                  |
   | ----------------------------- | ----------------------- |
   | the fencing append is refused | `lost`, nothing written |

5. A log that is only `run.started` gets the `started` decision.

   [log.append.cause-batch.director-resolved](../roles/executor.md#log.append.cause-batch.director-resolved) · MUST · ts — The batch that decides on `run.started` begins with `director.resolved`, and so does, after its cause, the first batch decided under a changed director.

6. Give every intent in flight an outcome, in log order, and decide on each.

   [exec.recover.order](../roles/executor.md#exec.recover.order) · MUST · rows — Recovery is sequential, in log order: each intent is re-dispatched or recorded, its outcome appended and decided on, before the next is handled (scenario `recover-in-log-order`).

   [exec.recover.ended](../roles/executor.md#exec.recover.ended) · MUST · rows — Once the run has ended an intent in flight is recorded `aborted` without a call.

   [exec.recover.ended.stop](../roles/executor.md#exec.recover.ended.stop) · MUST · rows — Once the run has ended a stop of a sidecar in flight is re-dispatched.

   [exec.recover.ended.each](../roles/executor.md#exec.recover.ended.each) · MUST · rows — Whether the run has ended is read for each intent, so an outcome recovered before it that ends the run ends it for the rest.

   [exec.recover.hydrated](../roles/executor.md#exec.recover.hydrated) · MUST · rows — A re-dispatched op is hydrated from the state at recovery, which is the state as of its intent for every idempotent op.

7. Decide on each settled outcome and pulled input, one atomic batch per cause, dispatching the intents it appends. Repeat until the run is `done` or `idle`.

   [exec.decide.per-cause](../roles/executor.md#exec.decide.per-cause) · MUST · rows — The executor then decides on each outcome as its call settles and on each input it pulls, one atomic batch per cause ([log.append.cause-batch](../roles/executor.md#log.append.cause-batch)).

   [exec.decide.once](../roles/executor.md#exec.decide.once) · MUST · rows — `decide` is called once per cause on the state with that cause applied.

   [exec.dispatch.order](../roles/executor.md#exec.dispatch.order) · MUST · rows — The intents a batch appends are dispatched once it is appended, and settle concurrently; the order they start in is the executor's.

   [exec.cycle.done](../roles/executor.md#exec.cycle.done) · MUST · rows — The cycle goes on until the run has its terminal event and nothing in flight (`done`).

   [exec.cycle.idle](../roles/executor.md#exec.cycle.idle) · MUST · rows — The cycle goes on until the run waits with nothing in flight and nothing in its inbox (`idle`).

   [exec.dispatch.ended-batch](../roles/executor.md#exec.dispatch.ended-batch) · MUST · rows — An intent appended in the batch that ends the run is never called: it is recorded `aborted` after the terminal event, but a sidecar's stop, which is called.

   [exec.cycle.ended.no-pull](../roles/executor.md#exec.cycle.ended.no-pull) · MUST · rows — Once the run has ended the executor pulls no input while a call is in flight; when the last outcome is recorded it pulls what is queued and records each `input.refused` `run-ended` ([input.ended.refused](../roles/executor.md#input.ended.refused), scenario `ended-waits-for-calls`).

Throughout:

[exec.append.valid](../roles/executor.md#exec.append.valid) · MUST · unchecked — Every event the executor appends passes `parseEvent` and `validateTransition` against the state before it.

[exec.input.acked](../roles/executor.md#exec.input.acked) · MUST · rows — The executor appends each pulled input once, deduplicating on `inputId` ([input.id.dedup](../roles/executor.md#input.id.dedup)), and acks it once appended (or already in the log).

[exec.cancel.wins](../roles/executor.md#exec.cancel.wins) · MUST · rows — Cancel wins, whatever its `decide` returned or threw, and the terminal event may land with calls in flight ([ending.in-flight](../roles/director.md#ending.in-flight), [outcome.ended.aborted](../roles/executor.md#outcome.ended.aborted)).

[exec.dispatch.port-throws](../roles/executor.md#exec.dispatch.port-throws) · MUST · rows — A port that throws gets a failed outcome with `port-error`.

[exec.lost](../roles/executor.md#exec.lost) · MUST · rows — Losing the lease (its fence refused, a renewal refused or unconfirmed, any append refused) aborts the executor's calls, appends nothing more, does not release the lease and returns `lost`.

[exec.halt](../roles/executor.md#exec.halt) · MUST · rows — A halted run, by `stop()` or a lost lease, aborts the signal of every call it made and appends nothing more.

### node-task.drive

<a id="node-task.drive"></a>
**node-task.drive** · MUST · unchecked — The reference node runs each task as a pure verdict over facts and a driver, the one place that calls the stores for it.

1. Acquire the run's lease; the verdict decides on what it answered: held, retired or busy.

2. Read the facts the task needs, given the lease's answer.

3. Ask the pure verdict over those facts.

4. Make the verdict's calls ahead of the append in order (an erasure's closes); the first refused stops the task.

   [erase.close-first](../roles/node.md#erase.close-first) · MUST · rows — `eraseRun` closes the run's inbox and then its blob store (`inbox.close`, `blobs.close`), their content with them, before it appends the record, so no input pushed and no bytes put after the record are kept.

5. Append at most once, at the verdict's `expectedSeq`, stamping each draft's envelope.

   | if                           | answer                                                                                   |
   | ---------------------------- | ---------------------------------------------------------------------------------------- |
   | the store refuses the append | the verdict's `refused` answer (`conflict` for a head that moved); nothing is reconciled |

6. Make the verdict's store calls in the order given; the first refused stops the rest.

   [erase.delete-run.order](../roles/node.md#erase.delete-run.order) · MUST · rows — `deleteRun(node, runId, signal?)` removes an ended run: its lease retired, then its inbox and blob store closed with their content (`inbox.close`, `blobs.close`), then its log.

   [erase.delete-run.stale-retire](../roles/node.md#erase.delete-run.stale-retire) · MUST · rows — A `deleteRun` whose retire the lease answers `LeaseLost` (its lease ran out and another took the run) removes nothing and answers `run-busy`.

   | if                                     | answer                               |
   | -------------------------------------- | ------------------------------------ |
   | the lease answers a retire `LeaseLost` | `run-busy`; no call after it is made |

7. Release the lease, unfinished when the verdict says so, whatever happened before.

## fixture

<a id="fixture.reference-reads"></a>
**fixture.reference-reads** · MUST · unchecked — The reference's own tests read the fixture files as another implementation would (`conformance-fixtures.test.ts`, `names.test.ts`, `executor-access.test.ts`, `transport.test.ts`, `handshakes.test.ts`, `codec.test.ts`, `duties-vectors.test.ts`, `tests/replay`).

<a id="fixture.generated"></a>
**fixture.generated** · MUST · ts — `bun run conformance` writes `states/`, and the answers of `transitions/accepted.jsonl`, from the reference.

<a id="fixture.vector.runner"></a>
**fixture.vector.runner** · MUST · types

Type: [`vectorCases`](../../EXPORTS.md)

<a id="fixture.vector.read"></a>
**fixture.vector.read** · MUST · types

Type: [`readVectors`](../../EXPORTS.md)

<a id="fixture.codegen.check"></a>
**fixture.codegen.check** · MUST · unchecked — `bun run codegen:check` holds the schema file to this layout with two generators, at the versions their folders pin: typify for Rust (`codegen/rust`) and go-jsonschema for Go (`codegen/go`).

<a id="fixture.codegen.golden"></a>
**fixture.codegen.golden** · MUST · unchecked — With each generator `bun run codegen:check` reads every event of every golden log, which must write back to the JSON value it was, each number spelled as it was.

<a id="fixture.codegen.parse"></a>
**fixture.codegen.parse** · MUST · unchecked — With each generator `bun run codegen:check` reads every parse vector (`packages/protocol/src/conformance/parse`).

<a id="fixture.codegen.allow-list"></a>
**fixture.codegen.allow-list** · MUST · unchecked — `codegen/allow-list.json` names, per language and under the reason for each, the refused vectors the generated types accept, the valid ones they refuse, and the valid ones they write back as another value.

<a id="fixture.codegen.allow-list.exact"></a>
**fixture.codegen.allow-list.exact** · MUST · unchecked — A vector off the list, or on it and no longer a gap, fails the check.

<a id="fixture.codegen.hand.member"></a>
**fixture.codegen.hand.member** · MUST · unchecked — Picking a member by kind, where the generator makes no union: Go's `Event` and `NewEvent` (`codegen/go/protocol/event.go`) read the kind and unmarshal into the member a table generated from the schema names, refusing a reserved module name there.

<a id="fixture.codegen.hand.numbers"></a>
**fixture.codegen.hand.numbers** · MUST · unchecked — A `number` read as a double must write `3`, not `3.0`.

<a id="fixture.codegen.hand.js-number"></a>
**fixture.codegen.hand.js-number** · MUST · unchecked — Rust reads each `number` into `JsNumber` (`codegen/rust/src/number.rs`).

<a id="fixture.codegen.hand.integer-spelling"></a>
**fixture.codegen.hand.integer-spelling** · MUST · unchecked — Both languages' integer types refuse an integer spelled `1.0` or `1e0`, which a reader must accept.

<a id="fixture.codegen.hand.unchecked"></a>
**fixture.codegen.hand.unchecked** · MUST · unchecked — What the generated types do not check:

| not checked                                      | in   | so                                       |
| ------------------------------------------------ | ---- | ---------------------------------------- |
| `null` where a key may only be absent            |      |                                          |
| `not`                                            | Rust | a reserved module name                   |
| `maximum`                                        | Rust | an integer past 2^53 − 1                 |
| `maxProperties`                                  |      |                                          |
| a key no shape declares (dropped)                | Go   | also a `causationId` where none is taken |
| an inner union (read as any value)               | Go   |                                          |
| a record's `patternProperties` and value lengths | Go   |                                          |

<a id="fixture.codegen.hand.checks-itself"></a>
**fixture.codegen.hand.checks-itself** · MUST · unchecked — An implementation checks what the generated types do not check itself, or validates a value against the schema before it reads it.

<a id="fixture.codegen.hand.beyond-shape"></a>
**fixture.codegen.hand.beyond-shape** · MUST · unchecked — Everything beyond a shape is left to code written by hand: the transition rules, the append rules, the folds.

## port

<a id="port.signal.last"></a>
**port.signal.last** · MUST · unchecked — Every operation takes an `AbortSignal` as its last argument: required on a driven op and on crypto, optional on the log store, lease, inbox and blobs.

<a id="port.abort.rejects"></a>
**port.abort.rejects** · MUST · rows — The other ports (log store, lease, inbox, crypto, blobs) reject an aborted call with an `Error` whose `name` is `"AbortError"`.

<a id="port.aborted"></a>
**port.aborted** · MUST · ts — The protocol exports `aborted()`, the failed result coded `aborted`.

<a id="port.abortable"></a>
**port.abortable** · MUST · types

Type: [`abortable`](../../EXPORTS.md)

<a id="port.abortable.rejects"></a>
**port.abortable.rejects** · MUST · ts — `abortable` rejects with an `AbortError` when the signal is already aborted or fires before `body` settles.

<a id="port.abortable.no-signal"></a>
**port.abortable.no-signal** · MUST · ts — With no signal `abortable` only runs `body`.

<a id="port.abortable.sync"></a>
**port.abortable.sync** · MUST · ts — `body` runs synchronously up to its first await.

Why: an in-memory adapter's check-then-write stays atomic.

<a id="port.disposable"></a>
**port.disposable** · MUST · unchecked — An adapter that owns resources (connections, processes, files, timers) returns its port intersected with `AsyncDisposable`: `[Symbol.asyncDispose]()` releases them, and an application holds it with `await using`.

<a id="port.no-close"></a>
**port.no-close** · MUST · unchecked — No port has a `close()` or `dispose()` operation.

<a id="port.lease.listen.abort"></a>
**port.lease.listen.abort** · MUST · rows — `listen` rejects with an `AbortError` on abort.

<a id="port.inbox.listen.abort"></a>
**port.inbox.listen.abort** · MUST · rows — The inbox's `listen` rejects with an `AbortError` on abort.

<a id="port.access.principal"></a>
**port.access.principal** · MAY · rows — A rule of access-static and access-grants may name `PortContext.principal`, who the work is for: `principal: "<id>"` or `"*"` for any run that has one.

<a id="port.access.principal.none"></a>
**port.access.principal.none** · MUST · rows — A run with no principal matches no rule that names one.

<a id="port.suites.case"></a>
**port.suites.case** · MUST · types — `@corbits-experimental/core-protocol/conformance` holds a list of cases per port.

Type: [`Case`](../../EXPORTS.md)

<a id="port.suites.lists"></a>
**port.suites.lists** · MUST · types

Type: [`logStoreCases`](../../EXPORTS.md), [`leaseCases`](../../EXPORTS.md), [`inboxCases`](../../EXPORTS.md), [`cryptoCases`](../../EXPORTS.md), [`integrityCases`](../../EXPORTS.md), [`inferenceCases`](../../EXPORTS.md), [`toolsCases`](../../EXPORTS.md), [`messagingCases`](../../EXPORTS.md), [`accessCases`](../../EXPORTS.md), [`secretsCases`](../../EXPORTS.md), [`isolationCases`](../../EXPORTS.md), [`blobsCases`](../../EXPORTS.md)

<a id="port.suites.lists.others"></a>
**port.suites.lists.others** · MUST · types

Type: [`moduleAdapterCases`](../../EXPORTS.md), [`codecCases`](../../EXPORTS.md), [`transportCases`](../../EXPORTS.md)

<a id="port.suites.no-runner"></a>
**port.suites.no-runner** · MUST · unchecked — Nothing `@corbits-experimental/core-protocol/conformance` loads imports a test runner.

<a id="port.suites.run-cases"></a>
**port.suites.run-cases** · MUST · ts — `runCases(cases, factory, fixture?): Promise<CaseReport[]>` runs each case, one at a time, on a fresh port from a `Factory<P> = () => Promise<Harness<P>>`, where `Harness<P> = { port; another?(); dispose?() }`, disposing it after, pass or fail.

<a id="port.suites.run-cases.report"></a>
**port.suites.run-cases.report** · MUST · ts — `runCases` reports each case as `CaseReport = { name; ok: boolean; error? }`, `error` what the case threw; it never rejects for a failing case.

Why: Any runner, or none, can bind it.

<a id="port.suites.shared"></a>
**port.suites.shared** · MUST · types

Type: [`logStoreSharedCases`](../../EXPORTS.md), [`leaseSharedCases`](../../EXPORTS.md), [`inboxSharedCases`](../../EXPORTS.md), [`blobsSharedCases`](../../EXPORTS.md)

<a id="port.suites.shared.another"></a>
**port.suites.shared.another** · MUST · rows — Each shared case asks `another`, the harness's `another()`, for the second handle, some before writing through the first and some after, and fails when the harness gives none.

<a id="port.suites.shared.left-out"></a>
**port.suites.shared.left-out** · MAY · unchecked — A store that has no second handle on its backing, such as a memory one, leaves the list out.

<a id="port.suites.lease-clock"></a>
**port.suites.lease-clock** · MUST · rows — `leaseClockCases`, whose subject is `LeaseAt = (clock: Clock) => Lease`, checks that a lease takes expiry from the clock it is given, to the millisecond.

<a id="port.suites.helpers.context"></a>
**port.suites.helpers.context** · MUST · types — For an adapter's own tests the entry also holds `context()` (a fresh `PortContext`) and `live()` (a signal never aborted).

Type: [`context`](../../EXPORTS.md), [`live`](../../EXPORTS.md)

<a id="port.suites.helpers.replay-fetch"></a>
**port.suites.helpers.replay-fetch** · MUST · types

Type: [`replayFetch`](../../EXPORTS.md), [`ReplayOptions`](../../EXPORTS.md)

<a id="port.suites.helpers.reader-tool"></a>
**port.suites.helpers.reader-tool** · MUST · types

Type: [`isolationReaderTool`](../../EXPORTS.md)

<a id="port.suites.executor"></a>
**port.suites.executor** · MUST · types — Each case calls the `ExecutorFactory` for every executor it runs: two at once to check fencing, one after another to check recovery.

Type: [`executorCases`](../../EXPORTS.md)

<a id="port.suites.executor.fixture"></a>
**port.suites.executor.fixture** · MUST · types

Type: [`ExecutorFixture`](../../EXPORTS.md), [`Stores`](../../EXPORTS.md)

<a id="port.suites.executor.scripted"></a>
**port.suites.executor.scripted** · MUST · types — Most of `executorCases` are the executor scenarios (below), run by `runScenario`; the rest script what a JSON file cannot: modules, which are code, director versions, an append answered `owed`, a store that fails its reads.

Type: [`runScenario`](../../EXPORTS.md)

<a id="port.suites.executor.scripted.more"></a>
**port.suites.executor.scripted.more** · MUST · unchecked — The rest of `executorCases` also script a lease service that hands out a stale token, an integrity scheme, and every golden log replayed event for event.

<a id="port.suites.executor.helpers"></a>
**port.suites.executor.helpers** · MUST · types — The helpers of `executorCases` are exported for an executor's own tests: `setup(factory, fixture, handlers, director, leaseTtlMs?)`, one run on fresh stores with scripted driven ports, started as a node would by its `start()`.

Type: [`setup`](../../EXPORTS.md)

<a id="port.suites.executor.helpers.more"></a>
**port.suites.executor.helpers.more** · MUST · types

Type: [`executorFor`](../../EXPORTS.md), [`nodeStart`](../../EXPORTS.md), [`scriptedDirector`](../../EXPORTS.md), [`listTools`](../../EXPORTS.md), [`ok`](../../EXPORTS.md)

<a id="port.suites.bun"></a>
**port.suites.bun** · MUST · types

Type: [`conformance`](../../EXPORTS.md), [`runCases`](../../EXPORTS.md)

<a id="port.suites.passes"></a>
**port.suites.passes** · MUST · unchecked — An adapter passes when its port's suite passes, and an executor when `executorCases` pass over a factory whose subject is its `ExecutorFactory`.

<a id="port.suites.groups.executor"></a>
**port.suites.groups.executor** · MUST · unchecked — The storage ports' suites come in two groups, by who calls: the executor group, `logStoreCases` (append, read, head), `leaseCases` (acquire, renew, release), `inboxCases` and `blobsCases` (put, get), runs against any client of those operations, an HTTP one among them.

<a id="port.suites.groups.inbox"></a>
**port.suites.groups.inbox** · MUST · types

Type: [`inboxCases`](../../EXPORTS.md)

<a id="port.suites.groups.node"></a>
**port.suites.groups.node** · MUST · types

Type: [`logStoreNodeCases`](../../EXPORTS.md), [`leaseNodeCases`](../../EXPORTS.md), [`inboxNodeCases`](../../EXPORTS.md), [`blobsNodeCases`](../../EXPORTS.md)

<a id="port.suites.groups.client-type"></a>
**port.suites.groups.client-type** · MUST · unchecked — A client's type is `Pick` of its port's executor operations.

<a id="port.suites.fixtures"></a>
**port.suites.fixtures** · MUST · unchecked — Each suite's fixture is made of its ops' inputs:

| suite                                                                                                    | fixture                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logStoreCases`, `leaseCases`, `inboxCases`, `cryptoCases`, `integrityCases`, `blobsCases`, `codecCases` | none                                                                                                                                                                                                                    |
| `transportCases`                                                                                         | none: its port is `TransportPorts`, `{ remote(token), transport, push, operator, revocable, revoke() }`, a node made fresh for each case and reached over the transport, and `another` a second node on the same stores |
| `inferenceCases`                                                                                         | `{ reply: { input, text }, toolCall: { input, name, arguments } }`, each `input` an `inference.complete` input                                                                                                          |
| `toolsCases`                                                                                             | `{ known }`, a `tools.run` input the adapter runs without error                                                                                                                                                         |
| `messagingCases`                                                                                         | `{ message }`, an `OutboundMessage` it can send                                                                                                                                                                         |
| `accessCases`                                                                                            | `{ allowed, denied }`, two `access.decide` inputs                                                                                                                                                                       |
| `secretsCases`                                                                                           | `{ agent, handle }`, a handle that agent may resolve                                                                                                                                                                    |
| `isolationCases`                                                                                         | `{ spec, reader? }`, a `SidecarSpec` it starts and the name of a tool there answering `{ name }` with what was delivered under it                                                                                       |
| `moduleAdapterCases`                                                                                     | `{ module, calls }`, the module and an input per op the adapter answers without error                                                                                                                                   |

<a id="port.suites.driven"></a>
**port.suites.driven** · MUST · rows — A driven suite takes a fixture that tells it what the adapter can do, and checks the positive path against the op's schema.

<a id="port.suites.driven.inference"></a>
**port.suites.driven.inference** · MUST · rows — Inference answers `InferenceFixture.reply` with an assistant turn holding its text, usage and `stopReason: "end"`, and `toolCall` with that tool call and `"tool-use"`.

<a id="port.suites.driven.tools"></a>
**port.suites.driven.tools** · MUST · rows — Tools run `ToolsFixture.known` without error, list it, and answer an unknown tool with an `isError` result coded `not-found`.

<a id="port.suites.driven.messaging"></a>
**port.suites.driven.messaging** · MUST · rows — Messaging sends `MessagingFixture.message` and returns a bare message id.

<a id="port.suites.driven.access"></a>
**port.suites.driven.access** · MUST · rows — Access allows `AccessFixture.allowed`, denies `denied` and denies a request no rule matches.

<a id="port.suites.driven.secrets"></a>
**port.suites.driven.secrets** · MUST · rows — Secrets resolve and seal `SecretsFixture.handle` for its `agent` (the envelope opens with `aad` = the recipient key and hashes to its `envelopeHash`), answer an unknown handle `not-found` and a stranger `denied`.

<a id="port.suites.driven.isolation"></a>
**port.suites.driven.isolation** · MUST · rows — Isolation starts `IsolationFixture.spec`, takes an envelope sealed for its key under a name and acknowledges it by `envelopeHash`.

<a id="port.suites.driven.isolation.not-found"></a>
**port.suites.driven.isolation.not-found** · MUST · rows — Isolation answers a call of a tool the sidecar does not run with an `isError` result coded `not-found`, and answers a delivery or call to an unknown or stopped sidecar `not-found`.

<a id="port.suites.driven.isolation.reader"></a>
**port.suites.driven.isolation.reader** · MUST · rows — Given `IsolationFixture.reader`, a tool the sidecar runs that answers `{ name }` with the text of the material delivered under `name`, a delivered credential reaches that tool by its name, and a redelivery under the name replaces it.

<a id="port.suites.driven.idempotent"></a>
**port.suites.driven.idempotent** · MUST · rows — A repeated idempotent op answers the same output (a seal, fresh each time, opens to the same credential).

<a id="port.suites.golden"></a>
**port.suites.golden** · MUST · types

Type: [`goldenLogs`](../../EXPORTS.md)

<a id="port.suites.golden.states"></a>
**port.suites.golden.states** · MUST · types

Type: [`goldenStates`](../../EXPORTS.md), [`GoldenState`](../../EXPORTS.md), [`goldenExpected`](../../EXPORTS.md)

<a id="port.suites.golden.executor"></a>
**port.suites.golden.executor** · MUST · ts — `executorCases` replay the golden logs through the executor, which must reproduce each log event for event.

<a id="port.suites.golden.protocol-change"></a>
**port.suites.golden.protocol-change** · MUST · unchecked — A change to a projection that changes a recorded state is a protocol change.

<a id="port.blobs.delete.closed.class"></a>
**port.blobs.delete.closed.class** · MUST · ts — In TypeScript a blob store rejects a delete it does not take with `DeleteShapeError`, whose `failure` is `invalid-request`.

Why: the class is how this implementation raises the refusal [port.blobs.delete.closed](../roles/blobs.md#port.blobs.delete.closed) states; a transcript shows only its code.

## scenario

<a id="scenario.runner"></a>
**scenario.runner** · MUST · unchecked — `runScenario(scenario, factory, fixture)` is the reference runner (`cases/executor-scenarios.ts`, `scenario-world.ts`, `scenario-log.ts`), over the fixture's log store and inbox.

<a id="scenario.step.await.reference"></a>
**scenario.step.await.reference** · MUST · unchecked — The reference gives up an `{ await }` after 10 s, failing the scenario.

<a id="scenario.rest.reference"></a>
**scenario.rest.reference** · MUST · unchecked — The reference takes three turns of the event loop in a row (`setImmediate`) with no store call in flight and nothing new (no store or lease call settled, no port call made or answered) as rest.

<a id="scenario.rest.reference.bound"></a>
**scenario.rest.reference.bound** · MUST · unchecked — The reference fails the scenario when there is no rest within 10 s.

## child

<a id="child.serve.next-at"></a>
**child.serve.next-at** · MUST · rows — Given `now`, of the rows left for later the earliest `notBefore` is when the node must look again; with none left there is no such time.

Example `duties/push-plan.jsonl#not-yet-due`:

```json
{
  "given": {
    "owed": [
      {
        "runId": "p",
        "input": {
          "kind": "input.timer",
          "data": { "inputId": "_timer-t", "timerId": "t" }
        },
        "notBefore": "2026-11-24T10:01:00.000Z",
        "replaces": true
      }
    ],
    "now": 1795514459999
  },
  "answer": { "push": [], "nextAt": "2026-11-24T10:01:00.000Z" }
}
```

## director-version

<a id="director-version.pick"></a>
**director-version.pick** · MUST · ts — `pickDirector(directors, previous, ref, hash)` is the rule every node in this repository uses, through `directorRegistry` or, on a hub, over the `{ ref, hash }` a worker's claim names:

| key        | when                                                                                             | answer                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `no-hash`  | no hash                                                                                          | the director of that ref among `directors`, never one of `previous`                                                                 |
| `held`     | a hash held, among `directors` or `previous` or anything they reach through `Director.directors` | that director, and nothing is recorded                                                                                              |
| `not-held` | a hash not held                                                                                  | the director of that ref among `directors` takes the run over, and the first batch decided under it begins with `director.resolved` |

## id

<a id="id.mint.uuid"></a>
**id.mint.uuid** · MUST · ts — The reference uses UUIDs.

## name

<a id="name.refusal.message-reference"></a>
**name.refusal.message-reference** · MUST · ts — The reference's message reads `"coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*)`.

## proto

<a id="proto.adapters.no-cross-import"></a>
**proto.adapters.no-cross-import** · MUST · ts — Adapters never import each other.

<a id="proto.imports.protocol"></a>
**proto.imports.protocol** · MUST · unchecked — Every package imports the protocol.

<a id="proto.adapters.kit"></a>
**proto.adapters.kit** · MAY · ts — Adapters may also share the non-normative `@corbits-experimental/core-adapter-kit`.

<a id="proto.kit.imports-protocol"></a>
**proto.kit.imports-protocol** · MUST · ts — `@corbits-experimental/core-adapter-kit` itself imports only the protocol.

## run

<a id="run.unserved.local"></a>
**run.unserved.local** · MUST · ts — `@corbits-experimental/core-local` settles each run before it drives it, so its own executor takes the run first unless the run is started and left undriven past its bound.
