# Reference: protocol

Generated from the rule records. Do not edit. Protocol 0.48.0.

`@corbits-experimental/core-protocol`, its tooling and its conformance harness. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [Procedures](#procedures)
  - [exec.run](#exec.run)
  - [node-task.drive](#node-task.drive)
- [fixture](#fixture)
- [op](#op)
- [port](#port)
- [scenario](#scenario)
- [sidecar](#sidecar)
- [wire](#wire)
- [blob](#blob)
- [child](#child)
- [command](#command)
- [conformance](#conformance)
- [convention](#convention)
- [director-version](#director-version)
- [director](#director)
- [erase](#erase)
- [exec](#exec)
- [fork](#fork)
- [format](#format)
- [gate](#gate)
- [id](#id)
- [input](#input)
- [integrity](#integrity)
- [intent](#intent)
- [kind](#kind)
- [log](#log)
- [module](#module)
- [name](#name)
- [payload](#payload)
- [proto](#proto)
- [readers](#readers)
- [reading](#reading)
- [run](#run)
- [value](#value)
- [view](#view)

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

   [exec.cycle.format](../roles/executor.md#exec.cycle.format) · MUST · rows — An event of a format the executor does not know is `refused`, `unsupported-format`: nothing is written and no lease is taken.

   [exec.cycle.blobs-absent](../roles/executor.md#exec.cycle.blobs-absent) · MUST · rows — A run that has not ended whose state holds a value the executor's blob store does not hold (none is held with no blob store) is `refused`, `blobs-absent` ([reading.absent.not-driven](../roles/executor.md#reading.absent.not-driven)): nothing is written and no lease is taken.

   [exec.cycle.blobs-absent.message](../roles/executor.md#exec.cycle.blobs-absent.message) · MUST · rows — The `blobs-absent` message names each such value's seq, path and blob.

   [exec.cycle.absent.unheld](../roles/executor.md#exec.cycle.absent.unheld) · MUST · rows — An absent value the state does not hold was erased once nothing needed it and is read as absent.

   [exec.cycle.absent.ended](../roles/executor.md#exec.cycle.absent.ended) · MUST · rows — An ended run reads as it is, absent values and all.

   | if                                                         | answer                                          |
   | ---------------------------------------------------------- | ----------------------------------------------- |
   | the log holds no `run.started`                             | `idle` at head 0                                |
   | an event of a format the executor does not know            | `refused` `unsupported-format`, nothing written |
   | a run not ended holds a value its blob store does not hold | `refused` `blobs-absent`, nothing written       |

2. Resolve the director and the hash the run is under, and fold the run with its modules.

   [exec.resolve](../roles/executor.md#exec.resolve) · MUST · rows — The executor resolves `run.started.directorRef` and the hash the run is under with `directors`, and folds the run with the director's modules.

   [exec.resolve.unresolved](../roles/executor.md#exec.resolve.unresolved) · MUST · rows — A run that resolves to `undefined` and has not ended is `unresolved`: nothing is written and no lease is taken.

   [exec.resolve.unserved-module](../roles/executor.md#exec.resolve.unserved-module) · MUST · rows — A director that carries a module none of `ports` serves (no adapter under its name, or one without an op the module has) is `refused`, with a `refusal` Failure coded `unserved-module`: nothing is written and no lease is taken.

   [exec.resolve.unserved-module.message](../roles/executor.md#exec.resolve.unserved-module.message) · MUST · rows — The `unserved-module` message is the sentence a node throws when it is built with such a director: `director "order" uses payments@1, and no "payments" adapter was given`.

   [exec.resolve.fail-unresolved](../roles/executor.md#exec.resolve.fail-unresolved) · MUST · rows — An executor given `failUnresolved`, which says of the run's ref that no version of it is held, instead fails the run once it has fenced (step 4), in one batch that decides nothing else ([log.append.cause-batch.unresolved](../roles/executor.md#log.append.cause-batch.unresolved)).

   [exec.resolve.fail-unresolved.batch](../roles/executor.md#exec.resolve.fail-unresolved.batch) · MUST · rows — That batch is `run.failed` with code `director-not-found`, caused by `run.started`, preceded on a log that is only `run.started` by `director.resolved` with an empty `directorHash`.

   | if                                                                                  | answer                                          |
   | ----------------------------------------------------------------------------------- | ----------------------------------------------- |
   | the ref resolves to nothing and the run has not ended                               | `unresolved`, nothing written                   |
   | the director carries a module no port serves, or one not reading a declared version | `refused` `unserved-module` or `module-version` |

3. Acquire the run's lease; renew it while held; release it on return.

   [exec.lease.busy](../roles/executor.md#exec.lease.busy) · MUST · rows — The executor acquires the run's lease as `executorId`; held by another, it returns `busy`.

   [exec.lease.renew](../roles/executor.md#exec.lease.renew) · MUST · rows — The executor renews the lease while it holds it.

   [exec.lease.release](../roles/executor.md#exec.lease.release) · MUST · rows — The executor releases the lease on return: clean when the cycle ended `done` or `idle` and no append it made was answered `owed`, `unfinished` otherwise.

   [exec.lease.unconfirmed](../roles/executor.md#exec.lease.unconfirmed) · MUST · rows — A lease whose release the store did not confirm (it could not be reached, or a renewal could not be confirmed) is renewed by its lease on the executor's next `run` of that run before it acquires anew.

   | if                               | answer |
   | -------------------------------- | ------ |
   | another executor holds the lease | `busy` |

4. Fence with an empty append, then read on from the state already read.

   [log.append.fencing.first](../roles/executor.md#log.append.fencing.first) · MUST · rows — An executor sends a fencing append right after it acquires a lease, so the previous holder is fenced out before the new one has anything to write.

   [exec.fence.lost](../roles/executor.md#exec.fence.lost) · MUST · rows — Its fence refused, the executor returns `lost` having written nothing.

   <a id="exec.fence.reads-on"></a>
   **exec.fence.reads-on** · MUST · ts — Having fenced, the executor reads on from step 1's state.

   | if                            | answer                  |
   | ----------------------------- | ----------------------- |
   | the fencing append is refused | `lost`, nothing written |

5. A log that is only `run.started` gets the `started` decision.

   [log.append.cause-batch.director-resolved](../roles/executor.md#log.append.cause-batch.director-resolved) · MUST · rows — The batch that decides on `run.started` begins with `director.resolved`, and so does, after its cause, the first batch decided under a changed director.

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

[exec.append.valid](../roles/executor.md#exec.append.valid) · MUST · rows — Every event the executor appends passes `parseEvent` and `validateTransition` against the state before it.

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

<a id="fixture.golden.blob-one-run"></a>
**fixture.golden.blob-one-run** · MUST · ts — Across the golden logs no blob name appears in two runs (`blob-name-one-run`, [blob.one-run](../roles/node.md#blob.one-run)).

<a id="fixture.golden.erased-run"></a>
**fixture.golden.erased-run** · MUST · ts — `erased-run` ends in the node's `values.erased`.

<a id="fixture.golden.handoff"></a>
**fixture.golden.handoff** · MUST · ts — `handoff-resalted` and `handoff-resalted-child` are a parent and its child, each naming its own copy of what passed between them.

<a id="fixture.golden.fork"></a>
**fixture.golden.fork** · MUST · ts — `fork-resealed` is a fork whose copied `run.started` keeps its id and time and names its own copy of the blob.

<a id="fixture.golden.sealed"></a>
**fixture.golden.sealed** · MUST · rows — `erased-run`, `handoff-resalted`, `handoff-resalted-child` and `fork-resealed` are sealed by the conformance stub scheme (`stubIntegrity`) and verify.

<a id="fixture.golden.replayed"></a>
**fixture.golden.replayed** · MUST · rows — `handoff-resalted` replayed under the fork's run id does not verify.

Why: a chain covers `runId` ([integrity.covers.run-id](../common/integrity.md#integrity.covers.run-id)).

<a id="fixture.vector.runner"></a>
**fixture.vector.runner** · MUST · types

Type: [`vectorCases`](../../EXPORTS.md)

<a id="fixture.vector.read"></a>
**fixture.vector.read** · MUST · types

Type: [`readVectors`](../../EXPORTS.md)

<a id="fixture.schema.id-ref"></a>
**fixture.schema.id-ref** · MUST · ts — Each id type's def (`RunId`, `EventId`, and the rest) is a `$ref` to the def `Id`.

<a id="fixture.schema.one-member"></a>
**fixture.schema.one-member** · MUST · ts — No event is a member of both unions of `Event` or of `NewEvent`.

<a id="fixture.schema.kernel"></a>
**fixture.schema.kernel** · MUST · ts — `<union>.kernel` has a member per kernel kind, each with a constant `kind`.

Why: so a generator makes an enum tagged by `kind`.

<a id="fixture.schema.module"></a>
**fixture.schema.module** · MUST · ts — `<union>.module` has the four module wrappers, each told apart by its kind's `pattern` beside `not: { pattern }`.

<a id="fixture.schema.integer-const"></a>
**fixture.schema.integer-const** · MUST · ts — Every integer constant says `type: "integer"`.

Why: so `v` is no float.

<a id="fixture.schema.type-names"></a>
**fixture.schema.type-names** · MUST · ts — A def's name, its dots dropped and each part capitalized, is a type name no other def has: `Data.run.started` is `DataRunStarted`.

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

## op

<a id="op.remote-ports.signature"></a>
**op.remote-ports.signature** · MUST · types

Type: [`createRemotePorts`](../../EXPORTS.md), [`RemotePortsOptions`](../../EXPORTS.md)

<a id="op.remote-ports.is-port"></a>
**op.remote-ports.is-port** · MUST · ts — Each port of `createRemotePorts` is the `Pick` of its executor operations, makes the same requests and returns the same results, so it is the port.

<a id="op.remote-ports.conforms"></a>
**op.remote-ports.conforms** · MUST · ts — Each port of `createRemotePorts` passes its port's executor conformance group against a node running on conforming adapters.

<a id="op.remote-error"></a>
**op.remote-error** · MUST · ts — A non-2xx answer rejects with a `RemoteError { operation, status, problem? }` naming the operation and the status.

<a id="op.remote-error.no-secret"></a>
**op.remote-error.no-secret** · MUST · ts — A `RemoteError` never names the token or the request.

<a id="op.remote-error.abort"></a>
**op.remote-error.abort** · MUST · ts — A 499, or a call whose signal is aborted, rejects with an `AbortError`.

<a id="op.operator.client-security"></a>
**op.operator.client-security** · MUST · ts — The operator API's client is held to the same transport security.

<a id="op.start-request.builder"></a>
**op.start-request.builder** · MUST · types

Type: [`startRequest`](../../EXPORTS.md), [`StartOptions`](../../EXPORTS.md)

<a id="op.failure-of.client"></a>
**op.failure-of.client** · MUST · ts — A client's refusal carries what `failureOf` read, so it reads as the node's own.

## port

<a id="port.signal.last"></a>
**port.signal.last** · MUST · unchecked — Every operation takes an `AbortSignal` as its last argument: required on a driven op and on crypto, optional on the log store, lease, inbox and blobs.

<a id="port.abort.rejects"></a>
**port.abort.rejects** · MUST · rows — The other ports (log store, lease, inbox, crypto, blobs) reject an aborted call with an `Error` whose `name` is `"AbortError"`.

<a id="port.failed"></a>
**port.failed** · MUST · ts — The protocol exports `failed({ message, code?, retryable?, retryAfterMs? })`: `failure(...)` as a failed result, assignable to every `PortResult`.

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

<a id="port.clock"></a>
**port.clock** · MUST · types

Type: [`Clock`](../../EXPORTS.md)

Why: tests can fix it.

<a id="port.ports-record"></a>
**port.ports-record** · MUST · types

Type: [`Ports`](../../EXPORTS.md)

<a id="port.log.interface"></a>
**port.log.interface** · MUST · unchecked — `LogStore`, the store of record, is not driven by intents.

```ts
interface LogStore {
  append(req: AppendRequest, signal?): Promise<AppendResult>;
  read(req: ReadRequest, signal?): Promise<Event[]>;
  head(req: HeadRequest, signal?): Promise<number>; // 0 for an unknown run
  listRuns(req: ListRunsRequest, signal?): Promise<ListRunsResult>;
  delete(req: DeleteRunRequest, signal?): Promise<void>;
}
type AppendRequest = {
  runId;
  expectedSeq?: number; // omitted only on a fencing append
  lease: number;
  events: NewEvent[];
};
type AppendResult =
  { ok: true; head: number; owed?: true } | { ok: false; error: AppendError };
type AppendError =
  | "LeaseLost"
  | "SequenceConflict"
  | "DuplicateEvent"
  | "ChainBroken" // only from a node's door, withIntegrity
  | "RunErased"; // only from a node's withSpill, for a run erased whole
type ReadRequest = {
  runId;
  fromSeq?: number;
  limit?: number;
  maxBytes?: number;
};
type HeadRequest = { runId };
type ListRunsRequest = {
  cursor?: string;
  limit?: number;
  live?: boolean;
  newest?: boolean;
  labels?: Labels;
};
type ListRunsResult = { runIds: RunId[]; cursor?: string };
type DeleteRunRequest = { runId };
```

<a id="port.lease.interface"></a>
**port.lease.interface** · MUST · unchecked — The lease port is `Lease`:

```ts
interface Lease {
  acquire(req: AcquireRequest, signal?): Promise<AcquireResult>;
  renew(req: RenewRequest, signal?): Promise<RenewResult>;
  release(req: ReleaseRequest, signal?): Promise<ReleaseResult>;
  abandoned(req: AbandonedRequest, signal?): Promise<Abandoned[]>;
  holder(req: HolderRequest, signal?): Promise<Holder | undefined>;
  listen(signal: AbortSignal): Promise<void>;
}
type AcquireRequest = { runId; executorId; ttlMs: number };
type AcquireResult =
  | { ok: true; lease: number; expiresAt: IsoTime }
  | { ok: false; heldBy: ExecutorId }
  | { ok: false; retired: true };
type RenewRequest = { runId; lease: number; ttlMs };
type RenewResult = { ok: true; expiresAt } | { ok: false; error: "LeaseLost" };
type ReleaseRequest = {
  runId;
  lease: number;
  unfinished?: boolean;
  retire?: boolean;
};
type ReleaseResult = { ok: true } | { ok: false; error: "LeaseLost" };
type AbandonedRequest = { limit: number; runId? };
type Abandoned = { runId; lease: number; waitedMs: number };
type HolderRequest = { runId };
type Holder = { executorId; lease: number; expiresAt: IsoTime };
```

<a id="port.lease.listen.abort"></a>
**port.lease.listen.abort** · MUST · rows — `listen` rejects with an `AbortError` on abort.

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

<a id="port.inbox.listen.abort"></a>
**port.inbox.listen.abort** · MUST · rows — The inbox's `listen` rejects with an `AbortError` on abort.

<a id="port.ops.signature"></a>
**port.ops.signature** · MUST · unchecked — A driven op is `(input, context, signal) => Promise<PortResult<Output>>`.

<a id="port.ops.context.bytes"></a>
**port.ops.context.bytes** · MUST · types

Type: [`BytesReader`](../../EXPORTS.md)

<a id="port.ops.context.built"></a>
**port.ops.context.built** · MUST · types

Type: [`portContext`](../../EXPORTS.md), [`bytesReader`](../../EXPORTS.md)

<a id="port.ops.output.bytes"></a>
**port.ops.output.bytes** · MUST · ts — A port's output names bytes it hands over with `bytes(source, mediaType)` ([blob.bytes.hand-over](#blob.bytes.hand-over)).

<a id="port.ops.types"></a>
**port.ops.types** · MUST · types

Type: [`Inference`](../../EXPORTS.md), [`Tools`](../../EXPORTS.md), [`Messaging`](../../EXPORTS.md), [`Access`](../../EXPORTS.md), [`Secrets`](../../EXPORTS.md), [`Isolation`](../../EXPORTS.md)

<a id="port.ops.hydrate"></a>
**port.ops.hydrate** · MUST · types

Type: [`hydrateInput`](../../EXPORTS.md), [`Hydration`](../../EXPORTS.md)

<a id="port.ops.transient"></a>
**port.ops.transient** · MUST · types

Type: [`TransientStore`](../../EXPORTS.md)

<a id="port.access.principal"></a>
**port.access.principal** · MAY · rows — A rule of access-static and access-grants may name `PortContext.principal`, who the work is for: `principal: "<id>"` or `"*"` for any run that has one.

<a id="port.access.principal.none"></a>
**port.access.principal.none** · MUST · rows — A run with no principal matches no rule that names one.

<a id="port.crypto.interface"></a>
**port.crypto.interface** · MUST · unchecked — The `Crypto` port:

```ts
interface Crypto {
  generateSigningKeyPair(signal?): Promise<KeyPair>; // Ed25519
  generateSealingKeyPair(signal?): Promise<KeyPair>; // X25519
  sign(req: SignRequest, signal?): Promise<Uint8Array>;
  verify(req: VerifyRequest, signal?): Promise<boolean>;
  seal(req: SealRequest, signal?): Promise<string>;
  open(req: OpenRequest, signal?): Promise<Uint8Array>;
}
type KeyPair = { publicKey: string; privateKey: string };
type SignRequest = { privateKey: string; content: Uint8Array };
type VerifyRequest = {
  publicKey: string;
  content: Uint8Array;
  signature: Uint8Array;
};
type SealRequest = {
  recipientPublicKey: string;
  plaintext: Uint8Array;
  aad: string;
};
type OpenRequest = { privateKey: string; envelope: string; aad: string };
```

<a id="port.crypto.types-only"></a>
**port.crypto.types-only** · MUST · unchecked — The crypto requests are types only, not schemas.

Why: they carry bytes and never cross a wire.

<a id="port.shape.image-block"></a>
**port.shape.image-block** · MUST · ts — `imageBlock(descriptor)` builds an image block of bytes in the run's blobs, or of `bytes(source, mediaType)` a writer hands over.

<a id="port.integrity.not-a-port"></a>
**port.integrity.not-a-port** · MUST · unchecked — An `IntegrityScheme` ([integrity.scheme.interface](#integrity.scheme.interface)) is not a port of `Ports` and is not driven by intents.

<a id="port.integrity.sha256.create"></a>
**port.integrity.sha256.create** · MUST · ts — The default scheme, `sha256`, is `createIntegritySha256({ crypto?, signingKey? })` of `@corbits-experimental/core-adapter-integrity-sha256`, whose `key` is a `string` when it is given a `signingKey`.

<a id="port.integrity.sha256.bytes.as-stored"></a>
**port.integrity.sha256.bytes.as-stored** · MUST · ts — The JSON is the event's as a store keeps it, `JSON.stringify`'s (a `toJSON` honoured, so a `Date` is its ISO string), so an event sealed with such a value verifies once read back.

<a id="port.integrity.sha256.exports"></a>
**port.integrity.sha256.exports** · MUST · unchecked — `@corbits-experimental/core-adapter-integrity-sha256` also exports `signProof(crypto, keyPair, content, signal?)` and `proofHolds(crypto, proof, content, signal?)`, the same Ed25519 `Proof` over any bytes, and `eventBytes` and `eventLink`, the bytes and the link as functions.

<a id="port.integrity.cases"></a>
**port.integrity.cases** · MUST · unchecked — `integrityCases` takes no fixture, and holds a scheme that signs and one that does not to:

| holds                                                                                                                                                                                                                                                                                              | rules                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| seal gives each event its prev, the scheme's link to the event before it tagged `<id>-`, after a head or none, and verify says that events continue from a head, or from none, with the key whose proof holds on each                                                                              | [integrity.scheme.seal-prev](../common/integrity.md#integrity.scheme.seal-prev), [integrity.scheme.verify](../common/integrity.md#integrity.scheme.verify), [integrity.tag.prev](../common/integrity.md#integrity.tag.prev)       |
| seal under a signing scheme gives every event a proof whose `key` is the scheme's own, tagged with its algorithm (`ed25519-<base64>`), and a stripped proof leaves the event unsigned                                                                                                              | [integrity.scheme.seal-proof](../common/integrity.md#integrity.scheme.seal-proof), [integrity.scheme.per-event](../common/integrity.md#integrity.scheme.per-event), [integrity.tag.key](../common/integrity.md#integrity.tag.key) |
| verify finds an edited, a reformatted, a removed and a reordered event                                                                                                                                                                                                                             | [integrity.covers.format](../common/integrity.md#integrity.covers.format), [integrity.covers.order](../common/integrity.md#integrity.covers.order)                                                                                |
| a chain covers the run id: a prefix replayed under another run id does not verify                                                                                                                                                                                                                  | [integrity.covers.run-id](../common/integrity.md#integrity.covers.run-id)                                                                                                                                                         |
| an edit of the last event is refused at that event by its proof, which signs all of its event but `seq` and `proof`, and with no proofs shows nowhere, the link that covers an event being in the event after it                                                                                   | [integrity.covers.proof](../common/integrity.md#integrity.covers.proof), [integrity.limits.last-edit](../common/integrity.md#integrity.limits.last-edit)                                                                          |
| verifyLog checks a whole log from seq 1 by the scheme its first prev names among those given, and refuses, naming its first bad seq in a `reason` that begins `seq <n>:`, a log that is not chained, is out of order, or is chained under a scheme or written in a format the reader does not know | [integrity.verify.scheme](../common/integrity.md#integrity.verify.scheme), [integrity.verify.refused](../common/integrity.md#integrity.verify.refused), [integrity.tag.reader](../roles/reader.md#integrity.tag.reader)           |
| verifyLog given trusted keys refuses an event no trusted key signed                                                                                                                                                                                                                                | [integrity.verify.trusted](../common/integrity.md#integrity.verify.trusted), [integrity.key.reader](../roles/reader.md#integrity.key.reader)                                                                                      |
| the chain covers a start's sigs as data and no scheme and not verifyLog reads them: a log whose sigs no key made verifies, and a changed or dropped signature breaks it                                                                                                                            | [integrity.covers.sigs](../common/integrity.md#integrity.covers.sigs), [run.sigs.kernel.unread](../common/run.md#run.sigs.kernel.unread)                                                                                          |
| verifyLog accepts a log with events dropped from its end, a shorter valid chain, signed or not, and answers as `signers[i]` the key whose proof holds on seq `i + 1`                                                                                                                               | [integrity.limits.truncation](../common/integrity.md#integrity.limits.truncation), [integrity.verify.signers](../common/integrity.md#integrity.verify.signers)                                                                    |
| verifyLog refuses an event that holds a value its `blobs` names (`seq <n>: it holds a value its blobs name: verify a log as stored, then fill it`)                                                                                                                                                 | [integrity.verify.as-stored](../common/integrity.md#integrity.verify.as-stored)                                                                                                                                                   |
| withIntegrity seals each bare batch with `scheme.seal` after the event at its `expectedSeq` and hands it to the store, keeping everything else of each event as given, passes a fencing append to the store, and answers with the head alone                                                       | [integrity.door.seals](../roles/node.md#integrity.door.seals), [integrity.door.passes.fencing](../roles/node.md#integrity.door.passes.fencing), [integrity.scheme.seal-keeps](../common/integrity.md#integrity.scheme.seal-keeps) |
| withIntegrity answers an append as the store does, `{ ok, head }`, with `owed` when the store says so, or the store's error, and never with the events as sealed                                                                                                                                   | [integrity.door.answer](../roles/node.md#integrity.door.answer)                                                                                                                                                                   |
| withIntegrity seals events that carry no `seq` before it appends them, and `seq` is the store's: the store numbers the sealed events, and they verify under any `seq`, which no scheme covers                                                                                                      | [integrity.covers.seq](../common/integrity.md#integrity.covers.seq), [integrity.covers.content](../common/integrity.md#integrity.covers.content)                                                                                  |
| withIntegrity seals a retry of the same bare events again after the same head, and the store answers it { ok, head } and keeps the first, however the seal is randomized                                                                                                                           | [integrity.door.retry.sealed](../roles/node.md#integrity.door.retry.sealed), [integrity.door.retry.answer](../roles/log-store.md#integrity.door.retry.answer)                                                                     |
| withIntegrity refuses as ChainBroken, writing nothing, a batch in which an event carries prev or proof, sealed for this run or another                                                                                                                                                             | [integrity.door.sealed](../roles/node.md#integrity.door.sealed)                                                                                                                                                                   |
| withIntegrity answers ChainBroken before LeaseLost, SequenceConflict and DuplicateEvent: a sealed batch under a lower lease, at a stale expectedSeq, of an event id already in the log                                                                                                             | [log.append.answers.chain-first](../roles/node.md#log.append.answers.chain-first)                                                                                                                                                 |
| withIntegrity passes a malformed append to the store unsealed, and the store rejects it                                                                                                                                                                                                            | [integrity.door.passes.malformed](../roles/node.md#integrity.door.passes.malformed)                                                                                                                                               |
| withIntegrity, when the event at `expectedSeq` is not there as it reads the log, never hands the store the append's events: it sends a fencing append with the request's lease, and answers LeaseLost when the store does and SequenceConflict otherwise                                           | [integrity.door.behind](../roles/node.md#integrity.door.behind), [integrity.door.behind.answer](../roles/node.md#integrity.door.behind.answer)                                                                                    |

<a id="port.module.served"></a>
**port.module.served** · MUST · unchecked — A module adapter is not a port of `Ports`: a module's ops are served by an adapter given under the module's name, beside the ports (`ExecutorOptions.ports.<module>`, and through it `@corbits-experimental/core-local`'s `ports`, a worker's `ports`).

<a id="port.module.adapter"></a>
**port.module.adapter** · MUST · types

Type: [`ModuleAdapter`](../../EXPORTS.md), [`ModuleOp`](../../EXPORTS.md)

<a id="port.module.adapter.typed"></a>
**port.module.adapter.typed** · MUST · unchecked — A module's `adapter({ ... })` types each function from the module's shapes and returns a `ModuleAdapter<name>`, branded with the module's name.

<a id="port.module.checked-ports"></a>
**port.module.checked-ports** · MUST · unchecked — Every node's `ports` (`ExecutorOptions`, `@corbits-experimental/core-local`'s, a worker's) is checked as written by `CheckedPorts`: under a port's name only that port, and under any other name only that module's adapter.

<a id="port.module.checked-ports.refused"></a>
**port.module.checked-ports.refused** · MUST · unchecked — Under `CheckedPorts`, `inferenc: ...`, a plain object, or one module's adapter under another's name does not compile.

<a id="port.module.cases"></a>
**port.module.cases** · MUST · unchecked — `moduleAdapterCases` takes the fixture `ModuleFixture = { module; calls }`, `calls` an input per op the adapter answers without error, and holds an adapter to:

| holds                                                              | rules                                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| each op answers its call with an output its shape takes            | [port.module.output](../roles/adapter.md#port.module.output)         |
| each answers an aborted signal with `aborted`                      | [port.module.aborted](../roles/adapter.md#port.module.aborted)       |
| an idempotent op called again with the same `key` answers the same | [port.module.idempotent](../roles/adapter.md#port.module.idempotent) |

<a id="port.blobs.interface"></a>
**port.blobs.interface** · MUST · unchecked — `Blobs` is the port, and `BlobName` the name of a blob as stored ([blob.name](../common/blob.md#blob.name), [blob.salt](../common/blob.md#blob.salt)):

```ts
interface Blobs {
  put(req: PutBlobRequest, signal?): Promise<{ blob: BlobName; size }>;
  get(req: GetBlobRequest, signal?): Promise<BlobBody | undefined>;
  stat(req: StatBlobsRequest, signal?): Promise<(number | undefined)[]>;
  delete(req: DeleteBlobsRequest, signal?): Promise<void>;
  close(req: DeleteRunRequest, signal?): Promise<void>;
}
type PutBlobRequest = { runId; size?; bytes: ByteStream; stored?: true };
type GetBlobRequest = {
  runId;
  blob: BlobName;
  range?: ByteRange;
  stored?: true;
};
type ByteRange = { offset; length }; // in the content
type BlobBody = { size; bytes: ByteStream }; // size first
type StatBlobsRequest = { runId; ids: BlobName[] };
type DeleteBlobsRequest =
  { runId; ids?: BlobName[] } | { runId; except: BlobName[] }; // closed
```

<a id="port.blobs.put.write-blob"></a>
**port.blobs.put.write-blob** · MUST · types

Type: [`writeBlob`](../../EXPORTS.md)

<a id="port.blobs.max.unstated"></a>
**port.blobs.max.unstated** · MUST · ts — When a put states no size, the node passes its bytes to the store through `capped(bytes, max)`, which errors with `BlobTooLargeError` past the maximum.

Why: No store need know the maximum.

<a id="port.blobs.delete.reading"></a>
**port.blobs.delete.reading** · MUST · types

Type: [`deleting`](../../EXPORTS.md), [`Deleting`](../../EXPORTS.md)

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

<a id="scenario.files"></a>
**scenario.files** · MUST · types — What an executor does is pinned by scenarios, one JSON file per rule in `packages/protocol/src/conformance/scenarios/`, named for its `id`, and exported as `executorScenarios`.

Type: [`executorScenarios`](../../EXPORTS.md)

<a id="scenario.runner"></a>
**scenario.runner** · MUST · unchecked — `runScenario(scenario, factory, fixture)` is the reference runner (`cases/executor-scenarios.ts`, `scenario-world.ts`, `scenario-log.ts`), over the fixture's log store and inbox.

<a id="scenario.listed"></a>
**scenario.listed** · MUST · unchecked — `bun run spec show` lists the scenarios citing a rule.

<a id="scenario.step.await.reference"></a>
**scenario.step.await.reference** · MUST · unchecked — The reference gives up an `{ await }` after 10 s, failing the scenario.

<a id="scenario.rest.reference"></a>
**scenario.rest.reference** · MUST · unchecked — The reference takes three turns of the event loop in a row (`setImmediate`) with no store call in flight and nothing new (no store or lease call settled, no port call made or answered) as rest.

<a id="scenario.rest.reference.bound"></a>
**scenario.rest.reference.bound** · MUST · unchecked — The reference fails the scenario when there is no rest within 10 s.

## sidecar

<a id="sidecar.spec.launch"></a>
**sidecar.spec.launch** · MUST · ts — An isolation adapter interprets `command` or `image` as it launches (a subprocess, a container), and passes `env`.

<a id="sidecar.spec.options"></a>
**sidecar.spec.options** · MUST · ts — Limits and working directories are the adapter's options, not part of the request.

<a id="sidecar.reference"></a>
**sidecar.reference** · MUST · ts — An adapter given no `command` runs the kit's reference sidecar (`@corbits-experimental/core-adapter-kit`, inside the `image` where there is one), which holds what it opens and runs no tools.

## wire

<a id="wire.codec.shape"></a>
**wire.codec.shape** · MUST · types

Type: [`Codec`](../../EXPORTS.md)

<a id="wire.codec.suite"></a>
**wire.codec.suite** · MUST · unchecked — `codecCases` holds any codec to the rule, round-tripping every value and every golden event.

<a id="wire.transport.client"></a>
**wire.transport.client** · MUST · types

Type: [`ClientTransport`](../../EXPORTS.md)

<a id="wire.transport.server"></a>
**wire.transport.server** · MUST · types

Type: [`ServerTransport`](../../EXPORTS.md), [`Presented`](../../EXPORTS.md), [`Handle`](../../EXPORTS.md)

<a id="wire.transport.hub"></a>
**wire.transport.hub** · MUST · ts — The hub's entry is `hub.handle`; its `fetch` serves the HTTP transport and hands each call to it, and `transports` adds others.

<a id="wire.transport.suite"></a>
**wire.transport.suite** · MUST · ts

| key            | when                                                                     | answer                                               |
| -------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `held-woken`   | `transportCases`: a held pull, when an input is pushed while it waits    | answers with the input                               |
| `held-aborted` | `transportCases`: a held call that is aborted                            | rejects with an `AbortError`                         |
| `door-held`    | `transportCases`: a held call whose credential is revoked while it waits | refused 401, the door judging it again as it answers |

<a id="wire.transport.remote-ports"></a>
**wire.transport.remote-ports** · MUST · unchecked — `createRemotePorts` picks the transport the endpoint's scheme names, HTTP for `https:` and `http:`, WebSocket for `wss:` and `ws:`, unless it is given one, and JSON unless given a `codec`.

<a id="wire.http.operator-client"></a>
**wire.http.operator-client** · MUST · unchecked — `createClientTransportHttp` is also what the operator API's client sends with.

Why: so both hold to one rule.

<a id="wire.endpoint.judged"></a>
**wire.endpoint.judged** · MUST · ts — The client holds the rule, and judges the endpoint when it is made, before any call.

Why: a node cannot see TLS a proxy ended in front of it.

<a id="wire.endpoint.refusal"></a>
**wire.endpoint.refusal** · MUST · types

Type: [`endpointRefusal`](../../EXPORTS.md), [`EndpointOptions`](../../EXPORTS.md), [`EndpointRefusal`](../../EXPORTS.md)

<a id="wire.endpoint.loopback.in-process"></a>
**wire.endpoint.loopback.in-process** · MUST · ts — In-process (`hub.connect`) is loopback.

## blob

<a id="blob.store.every-node"></a>
**blob.store.every-node** · MUST · ts — Every node has a blob store, `ports.blobs`, in memory (`createBlobsMemory()`) when it is given none.

Why: so media and large values work with no configuration.

<a id="blob.spill.events"></a>
**blob.spill.events** · MUST · types

Type: [`spillEvents`](../../EXPORTS.md)

<a id="blob.bytes.hand-over"></a>
**blob.bytes.hand-over** · MUST · types

Type: [`bytes`](../../EXPORTS.md), [`ByteSource`](../../EXPORTS.md)

## child

<a id="child.duties.signature"></a>
**child.duties.signature** · MUST · types

Type: [`nodeDuties`](../../EXPORTS.md)

<a id="child.duties.shape"></a>
**child.duties.shape** · MUST · types

Type: [`NodeDuties`](../../EXPORTS.md), [`PushDuty`](../../EXPORTS.md), [`AckDuty`](../../EXPORTS.md)

<a id="child.serve.signature"></a>
**child.serve.signature** · MUST · types

Type: [`serveDuties`](../../EXPORTS.md)

<a id="child.serve.duty-node"></a>
**child.serve.duty-node** · MUST · types

Type: [`DutyNode`](../../EXPORTS.md)

<a id="child.serve.duty-node.parts"></a>
**child.serve.duty-node.parts** · MUST · types

Type: [`DutyNode`](../../EXPORTS.md)

Why: for a node that caches states or does more once a run exists.

<a id="child.serve.executor-options"></a>
**child.serve.executor-options** · MUST · unchecked — An executor's options are a `DutyNode` as they stand.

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

## command

<a id="command.issue.typed"></a>
**command.issue.typed** · MUST · unchecked — `issue` is typed per port and op, so a misspelt op does not compile, nor a misspelt input field once `decide`'s return type is written `Command[]`.

Why: TypeScript checks an object literal for keys its type lacks only against a declared type, never an inferred return.

<a id="command.issue.input"></a>
**command.issue.input** · MUST · unchecked — `issue.input` is the issued input (`PortIssued`), which the intent records and the executor hydrates.

## conformance

<a id="conformance.transition.refused-rows"></a>
**conformance.transition.refused-rows** · MUST · ts — Each rule has a refused case in `transitions/refused.jsonl` but `known-kind`, whose events do not parse and are refused in `parse/refused.jsonl`.

<a id="conformance.transition.table-generated"></a>
**conformance.transition.table-generated** · MUST · unchecked — The table is written from the validator's own registry (`bun run conformance`).

## convention

<a id="convention.unchecked"></a>
**convention.unchecked** · MUST · unchecked — Nothing in `@corbits-experimental/core-protocol` checks or exports a convention.

## director-version

<a id="director-version.pick"></a>
**director-version.pick** · MUST · ts — `pickDirector(directors, previous, ref, hash)` is the rule every node in this repository uses, through `directorRegistry` or, on a hub, over the `{ ref, hash }` a worker's claim names:

| key        | when                                                                                             | answer                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `no-hash`  | no hash                                                                                          | the director of that ref among `directors`, never one of `previous`                                                                 |
| `held`     | a hash held, among `directors` or `previous` or anything they reach through `Director.directors` | that director, and nothing is recorded                                                                                              |
| `not-held` | a hash not held                                                                                  | the director of that ref among `directors` takes the run over, and the first batch decided under it begins with `director.resolved` |

## director

<a id="director.cause.module.handles"></a>
**director.cause.module.handles** · MUST · ts — A director reads a module's causes through the module's handles (`outcome(cause)`, `read(cause)`) on the `cause` `decide` is given, with no annotation or cast.

<a id="director.cause.module.switch"></a>
**director.cause.module.switch** · MUST · unchecked — In a director that carries a module, a `switch` on `cause.type` still covers every cause.

<a id="director.tools.lists"></a>
**director.tools.lists** · MUST · unchecked — `tools` lists the tools a director offers, what its runs may call.

Why: so a node knows them before a run starts.

<a id="director.tools.definitions-read"></a>
**director.tools.definitions-read** · MUST · unchecked — The protocol reads only the definitions of a director's `tools`.

<a id="director.tools.definition-alone"></a>
**director.tools.definition-alone** · MUST · ts — Neither `ref`, `hash` nor `decide` depends on what a tool carries beyond its definition.

<a id="director.holds"></a>
**director.holds** · MUST · unchecked — `directors` lists the directors a director **holds**: the children its runs start that it carries the code of (`child.spawned.directorRef`).

Why: so whoever holds the director can run them too.

<a id="director.registry.signature"></a>
**director.registry.signature** · MUST · types

Type: [`directorRegistry`](../../EXPORTS.md)

## erase

<a id="erase.run.signature"></a>
**erase.run.signature** · MUST · types

Type: [`eraseRun`](../../EXPORTS.md)

<a id="erase.removed"></a>
**erase.removed** · MUST · types

Type: [`Removed`](../../EXPORTS.md)

<a id="erase.forget"></a>
**erase.forget** · MUST · ts — `eraseRun`, `deleteRun` and `eraseValues` are given the node's `states` and forget what the node kept of the run (`RunStates.forget`) after every attempt on it, whether it answers ok, refuses or throws.

## exec

<a id="exec.factory"></a>
**exec.factory** · MUST · unchecked — A node takes an `ExecutorFactory` and never needs to know which executor it makes.

```ts
type ExecutorFactory = (options: ExecutorOptions) => Executor;

interface ExecutorOptions<P extends ExecutorPorts = ExecutorPorts> {
  readonly executorId: ExecutorId;
  readonly ports: P & CheckedPorts<P>;
  readonly directors: (
    ref: string,
    hash?: string,
  ) => Promise<Director | undefined>;
  readonly failUnresolved?: (ref: string) => boolean; // only a node that is the sole executor
  readonly clock?: Clock; // stamps `at`
  readonly ids?: () => string; // mints event and intent ids
  readonly leaseTtlMs?: number;
  readonly lingerMs?: number; // how long a run at rest keeps its lease, waiting for an input
}

interface Executor {
  run(runId: RunId): Promise<RunResult>;
  stop(): Promise<void>;
}

// The storage ports' executor operations only: a remote
// binding carries no more, and a node's own ports pass as they stand.
type ExecutorPorts = {
  readonly logStore: Pick<LogStore, "append" | "read" | "head">;
  readonly lease: Pick<Lease, "acquire" | "renew" | "release">;
  readonly inbox: Pick<Inbox, "pull" | "ack">;
  readonly blobs?: Pick<Blobs, "put" | "get">;
} & Partial<Pick<Ports, DrivenPortName>> &
  ModulePorts; // { readonly [module: string]: unknown }

// The ports as written, checked: a protocol port under its own name, and
// under any other only the adapter of the module of that name.
type CheckedPorts<P> = {
  readonly [K in keyof P]: string extends K
    ? unknown
    : K extends keyof Ports
      ? P[K]
      : ModuleAdapter<K & string>;
};

type RunResult = {
  readonly status: RunOutcome;
  readonly head: number;
  readonly refusal?: Failure; // with "refused": why
};
type RunOutcome = "done" | "idle" | "busy" | "lost" | "unresolved" | "refused";
```

<a id="exec.decide.thrown-message"></a>
**exec.decide.thrown-message** · MUST · ts — What was thrown is `thrownMessage(thrown)`: an `Error`'s message, else its string form, else `a thrown <type>` when even that throws.

## fork

<a id="fork.signature"></a>
**fork.signature** · MUST · types

Type: [`forkRun`](../../EXPORTS.md), [`ForkRequest`](../../EXPORTS.md)

## format

<a id="format.protocol-version.semver"></a>
**format.protocol-version.semver** · MUST · unchecked — `PROTOCOL_VERSION` is semver.

<a id="format.protocol-version.names"></a>
**format.protocol-version.names** · MUST · unchecked — `PROTOCOL_VERSION` names this document and the API of `@corbits-experimental/core-protocol`: ports, wire shapes, projections, helpers.

<a id="format.protocol-version.bumps"></a>
**format.protocol-version.bumps** · MUST · unchecked — Adding a port op, a projection or a helper is a minor bump; changing a port signature or a wire shape is a major one; before 1.0.0 a minor bump stands in for a major one.

<a id="format.protocol-version.dependency"></a>
**format.protocol-version.dependency** · MUST · ts — A layered package lists `@corbits-experimental/core-protocol` under `dependencies`.

<a id="format.open.module-shapes"></a>
**format.open.module-shapes** · MUST · ts — A module's own shapes say for themselves what they take.

<a id="format.unknown.thrown"></a>
**format.unknown.thrown** · MUST · ts — A fold (`runState`, `moduleFold`, `readState`, `runStates`) and `followEvents` throw the `unsupported-format` refusal as `UnsupportedFormat`, whose `failure` it is.

## gate

<a id="gate.check.signature"></a>
**gate.check.signature** · MUST · types — A node checks an answer before it pushes it.

Type: [`answerInput`](../../EXPORTS.md)

## id

<a id="id.types"></a>
**id.types** · MUST · unchecked — Each id type is exported as a schema and a type of the same name.

| Type                                      | Minted by                    | Meaning                                     |
| ----------------------------------------- | ---------------------------- | ------------------------------------------- |
| `RunId`                                   | the node that starts the run | one run                                     |
| `EventId`                                 | the executor (or the node)   | one event                                   |
| `IntentId`                                | the executor or the director | one intent; its outcome carries the same id |
| `ExecutorId`                              | the node's operator          | the actor on every event; a name            |
| `StepId`, `TimerId`, `SignalId`, `GateId` | the director or the executor | scoped to a run                             |
| `SidecarId`                               | the isolation adapter        | one sidecar                                 |
| `CredentialHandle`                        | the deployer                 | a secret by reference; never its value      |

<a id="id.mint.uuid"></a>
**id.mint.uuid** · MUST · ts — The reference uses UUIDs.

<a id="id.type.string"></a>
**id.type.string** · MUST · unchecked — An id type is `string`, named for the reader.

<a id="id.is-id"></a>
**id.is-id** · MUST · types

Type: [`isId`](../../EXPORTS.md)

## input

<a id="input.id.send-mints"></a>
**input.id.send-mints** · MUST · ts — A chat `send` (a local runtime's or the client's) is the message's source and mints its id once per call.

<a id="input.accept.signature"></a>
**input.accept.signature** · MUST · types

Type: [`acceptInput`](../../EXPORTS.md), [`Accepted`](../../EXPORTS.md)

<a id="input.cancel-input.signature"></a>
**input.cancel-input.signature** · MUST · rows

Type: [`cancelInput`](../../EXPORTS.md)

<a id="input.accept.same-words"></a>
**input.accept.same-words** · MUST · ts — Every node refuses an input in the same words because each asks `acceptInput`.

<a id="input.push.signature"></a>
**input.push.signature** · MUST · types

Type: [`pushInput`](../../EXPORTS.md), [`InputNode`](../../EXPORTS.md)

<a id="input.push.every-node"></a>
**input.push.every-node** · MUST · ts — A local runtime and the hub both take every input with `pushInput`; [op.failure-of](../roles/node.md#op.failure-of) says how each refusal answers over HTTP.

## integrity

<a id="integrity.scheme.interface"></a>
**integrity.scheme.interface** · MUST · unchecked — Everything integrity depends on is behind one interface, `IntegrityScheme`:

```ts
interface IntegrityScheme {
  readonly id: string; // the tag on every prev it writes
  readonly key?: string; // the key its proofs name, when it signs
  seal(
    head: NewEvent | undefined,
    events: readonly NewEvent[],
    signal?,
  ): Promise<NewEvent[]>;
  verify(
    head: NewEvent | undefined,
    events: readonly NewEvent[],
    signal?,
  ): Promise<IntegrityReport>;
}
type IntegrityReport =
  | { ok: true; signers: (string | undefined)[] }
  | { ok: false; index: number; reason: string };
type Proof = { key: string; sig: string };
```

Why: so nothing in the protocol, the executor or a node knows an algorithm.

<a id="integrity.door.signature"></a>
**integrity.door.signature** · MUST · types

Type: [`withIntegrity`](../../EXPORTS.md)

<a id="integrity.verify.signature"></a>
**integrity.verify.signature** · MUST · types

Type: [`verifyLog`](../../EXPORTS.md), [`VerifyLogOptions`](../../EXPORTS.md), [`LogVerdict`](../../EXPORTS.md)

## intent

<a id="intent.port-ops"></a>
**intent.port-ops** · MUST · unchecked — The `PortOps` table lists every `(port, op, issued, input, output, recorded, idempotent)`.

<a id="intent.port-names"></a>
**intent.port-names** · MUST · types — `PortName` names all eleven ports; `DrivenPortName` names the six with intents and `OpName<P>` the ops of one.

Type: [`PortName`](../../EXPORTS.md), [`DrivenPortName`](../../EXPORTS.md), [`OpName`](../../EXPORTS.md)

## kind

<a id="kind.class-kinds"></a>
**kind.class-kinds** · MUST · types

Type: [`DecisionKind`](../../EXPORTS.md), [`InputKind`](../../EXPORTS.md), [`IntentKind`](../../EXPORTS.md), [`OutcomeKind`](../../EXPORTS.md), [`DecisionData`](../../EXPORTS.md), [`InputData`](../../EXPORTS.md)

<a id="kind.decision-draft"></a>
**kind.decision-draft** · MUST · types

Type: [`DecisionDraft`](../../EXPORTS.md)

<a id="kind.schemas"></a>
**kind.schemas** · MUST · types

Type: [`Event`](../../EXPORTS.md), [`NewEvent`](../../EXPORTS.md), [`NewInput`](../../EXPORTS.md)

<a id="kind.parse.parsed"></a>
**kind.parse.parsed** · MUST · types

Type: [`Parsed`](../../EXPORTS.md)

Why: so no caller handles the schema library's own errors.

<a id="kind.schema.file"></a>
**kind.schema.file** · MUST · ts — `packages/protocol/schema/protocol.schema.json` is every exported schema as JSON Schema (draft 2020-12), the language-neutral form of these shapes.

Why: it is the language-neutral form of these shapes.

<a id="kind.schema.defs"></a>
**kind.schema.defs** · MUST · unchecked — The schema file's `$defs` are keyed by export name, and the driven ops by `PortOps.<port>.<op>.<issued|input|output|recorded>`.

<a id="kind.schema.layout"></a>
**kind.schema.layout** · MUST · ts — The schema file is laid out for code generators too: every id is the def `Id`, each event kind's payload is `Data.<kind>` (a module's, `ModuleData.<class>`).

Why: so code generators read the file too.

<a id="kind.schema.unions"></a>
**kind.schema.unions** · MUST · ts — In the schema file `Event` and `NewEvent` are each `oneOf` a union tagged by a constant `kind`, `<union>.kernel`, and the module wrappers, `<union>.module`.

<a id="kind.schema.generated"></a>
**kind.schema.generated** · MUST · ts — The schema file is generated from the package (`bun run schema`), and the package's tests fail while it is stale.

<a id="kind.schema.exact"></a>
**kind.schema.exact** · MUST · ts — Every shape is emitted exactly; none needs the generator's fallback for a construct JSON Schema cannot express.

<a id="kind.schema.patterns"></a>
**kind.schema.patterns** · MUST · ts — The schema file's patterns are in the subset of ECMA-262 patterns that RE2 also accepts: no lookaround, no backreference, no `\d`, `\s` or `\w`, and the escapes `\t`, `\n`, `\v`, `\f`, `\r` and those of a metacharacter only.

Why: so a validator built on RE2, Rust's `regex` or ECMAScript gives each the same verdict.

<a id="kind.schema.patterns.classes"></a>
**kind.schema.patterns.classes** · MUST · ts — In a pattern of the schema file a class is spelled out, a message id's whitespace as ECMAScript's `\s` lists it.

<a id="kind.schema.not-pattern"></a>
**kind.schema.not-pattern** · MUST · ts — A name a module may not take is a pattern beside `not: { pattern }`, and a length is `minLength` and `maxLength`, never a counting pattern.

<a id="kind.schema.json-schema-of"></a>
**kind.schema.json-schema-of** · MUST · types — `jsonSchemaOf(shape, { dialect?: null }?)` is a shape's JSON Schema as the file has it, for any shape built from the exported shapes (a module's among them); a construct JSON Schema cannot express throws.

Type: [`jsonSchemaOf`](../../EXPORTS.md)

## log

<a id="log.append.verdict.state"></a>
**log.append.verdict.state** · MUST · unchecked — `appendVerdict` is given `{ placed: ReadonlyMap<string, number>; head: number; current: number | undefined }`: the seq of each of the request's event ids already in the log, the head, and the greatest lease accepted.

<a id="log.read.follow"></a>
**log.read.follow** · MUST · types

Type: [`followEvents`](../../EXPORTS.md)

<a id="log.read.follow.pages"></a>
**log.read.follow.pages** · MUST · ts — `followEvents` yields the events from `fromSeq` (1 unless given) in pages of `limit`, then each as it is appended.

<a id="log.read.follow.ends"></a>
**log.read.follow.ends** · MUST · ts — `followEvents` ends after the terminal event (an outcome logged after it is not yielded) or once `signal` has fired, checked between reads so it ends rather than fails.

<a id="log.read.follow.wait"></a>
**log.read.follow.wait** · MUST · ts — When `followEvents` has read everything it calls `wait(): Promise<void>`, which the node resolves on its next append to the run, a poll, or `signal`, and reads again.

<a id="log.read.follow.armed"></a>
**log.read.follow.armed** · MUST · ts — `followEvents` arms `wait` before it checks the head, so an append in between is never missed.

<a id="log.read.follow.no-chain"></a>
**log.read.follow.no-chain** · MUST · unchecked — `followEvents` holds no promise chain per wait, so a run followed for hours costs no more than one followed for a second.

## module

<a id="module.event.generic"></a>
**module.event.generic** · MUST · types

Type: [`Event`](../../EXPORTS.md)

<a id="module.classify"></a>
**module.classify** · MUST · types

Type: [`classifyKind`](../../EXPORTS.md), [`KindOf`](../../EXPORTS.md)

<a id="module.classify.is-module"></a>
**module.classify.is-module** · MUST · types

Type: [`isModuleKind`](../../EXPORTS.md)

<a id="module.classify.awaits-input"></a>
**module.classify.awaits-input** · MUST · types

Type: [`awaitsInput`](../../EXPORTS.md)

<a id="module.declared.director"></a>
**module.declared.director** · MUST · types

Type: [`Director`](../../EXPORTS.md)

<a id="module.read.signature"></a>
**module.read.signature** · MUST · types — `readRun` reads a log as someone holding `modules`; each held module's state is beside the kernel's: its handle's `read(state)` returns it.

Type: [`readRun`](../../EXPORTS.md), [`RunRead`](../../EXPORTS.md)

<a id="module.fold"></a>
**module.fold** · MUST · unchecked — `moduleFold(modules)` is the projection `readRun` folds with.

<a id="module.define.signature"></a>
**module.define.signature** · MUST · types

Type: [`defineModule`](../../EXPORTS.md), [`ModuleSpec`](../../EXPORTS.md)

<a id="module.define.shapes"></a>
**module.define.shapes** · MUST · ts — Shapes are schemas (arktype types, so each converts to JSON Schema); an op is `{ input; output; idempotent? }`.

<a id="module.define.version"></a>
**module.define.version** · MUST · ts — `version` is a positive integer, default 1, that names the module's shapes and their meaning exactly.

Why: a version names the module's shapes and their meaning exactly: a module folds nothing written under a version it does not read ([module.state.exact](../common/module.md#module.state.exact)).

<a id="module.define.reads"></a>
**module.define.reads** · MUST · ts — `reads` is the older versions the module's reducer folds, each a positive integer below `version`, or `defineModule` throws.

<a id="module.define.idempotent"></a>
**module.define.idempotent** · MUST · ts — `idempotent` defaults to false.

<a id="module.define.state-default"></a>
**module.define.state-default** · MUST · rows — `state` defaults to an object of lists, one per event, op and input by its local name: each event and input adds its `data.data`, each outcome its `data.result` to its op's, in log order.

<a id="module.define.throws"></a>
**module.define.throws** · MUST · ts

| key          | when                                                                                               | answer |
| ------------ | -------------------------------------------------------------------------------------------------- | ------ |
| `name-twice` | `defineModule` is given a name used twice across events, ops and inputs                            | throws |
| `no-schema`  | `defineModule` is given a shape with no JSON Schema                                                | throws |
| `default`    | `defineModule` is given a shape with a default                                                     | throws |
| `length`     | `defineModule` is given a shape with arktype's own bound on a string's length other than non-empty | throws |

Why: So a module's shapes mean to a reader holding only their schemas what they mean here.
Why (`default`): the schema cannot fill one in.
Why (`length`): it counts UTF-16 units, JSON Schema code points.

<a id="module.code-points"></a>
**module.code-points** · MUST · ts — A module bounds a length with `codePoints(min, max)`, the shape the protocol bounds its own lengths with: it counts code points and is published as `minLength` and `maxLength`, so its check and its schema agree.

Why: `codePoints` is the shape the protocol bounds its own lengths with.

<a id="module.handles"></a>
**module.handles** · MUST · ts — What `defineModule` returns is the `Module` and its typed handles: `events.<e>.append(data)`, `ops.<o>.issue(input, intentId?)`, `read(state)`, and `adapter({ <op>: fn })`, a `ModuleAdapter<name>` branded with the module's name.

<a id="module.handles.op-read"></a>
**module.handles.op-read** · MUST · ts — `ops.<o>.outcome(cause)` returns the op's result and `.issued(cause)` what it was called with, when the cause is its outcome.

<a id="module.handles.input"></a>
**module.handles.input** · MUST · ts — `inputs.<i>(data, { id, principal?, sigs? })` builds the `NewInput`, its id `<module>:<id>`.

<a id="module.handles.input-id"></a>
**module.handles.input-id** · MUST · ts — `id` is required, the input's identity at its source, such as a provider's event id; building an input without it does not compile and throws.

Why: `id` is the input's identity at its source, such as a provider's event id, so the same event pushed twice is appended once ([input.id.dedup](../roles/executor.md#input.id.dedup)).

<a id="module.handles.input-read"></a>
**module.handles.input-read** · MUST · ts — `inputs.<i>.read(cause)` returns the input as the run took it, `Received<T> = { name; inputId; principal?; data: T; seq }`.

<a id="module.op-types"></a>
**module.op-types** · MUST · types

Type: [`OpInput`](../../EXPORTS.md), [`OpOutput`](../../EXPORTS.md)

<a id="module.ports.checked"></a>
**module.ports.checked** · MUST · types

Type: [`CheckedPorts`](../../EXPORTS.md)

<a id="module.ports.no-compile"></a>
**module.ports.no-compile** · MUST · unchecked — A misspelt port, a plain object or another module's adapter in a node's `ports` (`CheckedPorts<P>`) does not compile.

## name

<a id="name.exported"></a>
**name.exported** · MUST · types

Type: [`Name`](../../EXPORTS.md), [`isName`](../../EXPORTS.md)

<a id="name.pattern.tests"></a>
**name.pattern.tests** · MUST · types

Type: [`isPattern`](../../EXPORTS.md), [`matchName`](../../EXPORTS.md)

<a id="name.word.pattern-refusal"></a>
**name.word.pattern-refusal** · MUST · types

Type: [`wordPatternRefusal`](../../EXPORTS.md), [`matchWord`](../../EXPORTS.md)

<a id="name.refusal.shape"></a>
**name.refusal.shape** · MUST · types

Type: [`NameRefusal`](../../EXPORTS.md), [`NameReason`](../../EXPORTS.md), [`nameRefusal`](../../EXPORTS.md), [`patternRefusal`](../../EXPORTS.md), [`wordPatternRefusal`](../../EXPORTS.md), [`parseWord`](../../EXPORTS.md)

<a id="name.refusal.schema-verdict"></a>
**name.refusal.schema-verdict** · MUST · ts — The `Name` schema gives a verdict, only `nameRefusal` a reason.

<a id="name.refusal.message-reference"></a>
**name.refusal.message-reference** · MUST · ts — The reference's message reads `"coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*)`.

<a id="name.vectors.pairs"></a>
**name.vectors.pairs** · MUST · ts — The vectors in `names/` pin every rule, a row for each pair of reasons that can apply at once.

## payload

<a id="payload.define"></a>
**payload.define** · MUST · types

Type: [`definePayload`](../../EXPORTS.md), [`Payload`](../../EXPORTS.md)

<a id="payload.read"></a>
**payload.read** · MUST · ts — `read(value)` returns the data when `value` is of that kind and its data fits `shape`, else `undefined`.

Why: so a reader tells the values apart without a cast.

## proto

<a id="proto.exports.listed"></a>
**proto.exports.listed** · MUST · ts — The exports list, generated from the package, names every export.

<a id="proto.exports.described"></a>
**proto.exports.described** · MUST · unchecked — An export these documents do not describe is a bug in one of them.

<a id="proto.adapters.no-cross-import"></a>
**proto.adapters.no-cross-import** · MUST · ts — Adapters never import each other.

<a id="proto.imports.protocol"></a>
**proto.imports.protocol** · MUST · unchecked — Every package imports the protocol.

<a id="proto.adapters.kit"></a>
**proto.adapters.kit** · MAY · ts — Adapters may also share the non-normative `@corbits-experimental/core-adapter-kit`.

<a id="proto.kit.imports-protocol"></a>
**proto.kit.imports-protocol** · MUST · ts — `@corbits-experimental/core-adapter-kit` itself imports only the protocol.

## readers

<a id="readers.agent-output"></a>
**readers.agent-output** · MUST · ts — An agent's output is `textOf` its last reply.

<a id="readers.report.every-node"></a>
**readers.report.every-node** · MUST · ts — Every node reports a run with `runReport`, so a local runtime and the hub agree on it by construction.

<a id="readers.settled.run-stops"></a>
**readers.settled.run-stops** · MUST · ts — `@corbits-experimental/core-local`'s `runtime.run` and the client's `run` both stop on `isSettled`.

## reading

<a id="reading.absent-values"></a>
**reading.absent-values** · MUST · types

Type: [`absentValues`](../../EXPORTS.md)

<a id="reading.filled-log"></a>
**reading.filled-log** · MUST · types

Type: [`filledLog`](../../EXPORTS.md), [`LogReader`](../../EXPORTS.md)

## run

<a id="run.unserved.local"></a>
**run.unserved.local** · MUST · ts — `@corbits-experimental/core-local` settles each run before it drives it, so its own executor takes the run first unless the run is started and left undriven past its bound.

<a id="run.failure.build"></a>
**run.failure.build** · MUST · types

Type: [`failure`](../../EXPORTS.md)

<a id="run.start.node"></a>
**run.start.node** · MUST · types

Type: [`StartNode`](../../EXPORTS.md)

<a id="run.start.node.executor-options"></a>
**run.start.node.executor-options** · MUST · types

Type: [`StartNode`](../../EXPORTS.md), [`ExecutorOptions`](../../EXPORTS.md)

<a id="run.start.duty"></a>
**run.start.duty** · MUST · types

Type: [`StartDuty`](../../EXPORTS.md)

<a id="run.start.requested"></a>
**run.start.requested** · MUST · types

Type: [`startRequested`](../../EXPORTS.md)

## value

<a id="value.size.functions"></a>
**value.size.functions** · MUST · types

Type: [`jcs`](../../EXPORTS.md), [`jcsBytes`](../../EXPORTS.md)

## view

<a id="view.fold.pure"></a>
**view.fold.pure** · MUST · ts — `fold` never changes the state it is given.

<a id="view.ids.has"></a>
**view.ids.has** · MUST · types

Type: [`IdSet`](../../EXPORTS.md)

<a id="view.ids.constant-time"></a>
**view.ids.constant-time** · MUST · ts — Adding to an `IdSet` takes constant time however many the run holds.

<a id="view.read.signature"></a>
**view.read.signature** · MUST · types — A node reads a run's state from its store filled ([reading.fill](../roles/node.md#reading.fill)).

Type: [`readState`](../../EXPORTS.md)

<a id="view.read.at-head"></a>
**view.read.at-head** · MUST · ts — `readState` asks the head and returns `cached` itself when nothing was appended past it.

<a id="view.read.past-cached"></a>
**view.read.past-cached** · MUST · ts — When something was appended past it, `readState` reads only the events after `cached.head` and folds them onto it.

<a id="view.read.deleted"></a>
**view.read.deleted** · MUST · ts — A head below `cached.head` means the run was deleted, and `readState` folds from the start.

<a id="view.read.once"></a>
**view.read.once** · MUST · ts — A node that keeps the last state of each run it serves and passes it back reads each event once.

<a id="view.states.signature"></a>
**view.states.signature** · MUST · types

Type: [`runStates`](../../EXPORTS.md), [`RunStates`](../../EXPORTS.md)

<a id="view.states.state"></a>
**view.states.state** · MUST · ts — `state` is `readState` from the state kept (the one with the furthest head when reads overlap).

<a id="view.states.live"></a>
**view.states.live** · MUST · ts — `live` folds every run the store lists as live.

<a id="view.states.tree"></a>
**view.states.tree** · MUST · ts — `tree` is the run and every descendant its parent does not yet see ended.

<a id="view.states.forget"></a>
**view.states.forget** · MUST · ts — `forget` drops the state kept of a run ([erase.forget](#erase.forget)).

<a id="view.states.forget.in-flight"></a>
**view.states.forget.in-flight** · MUST · ts — A read of the run under way when it is forgotten answers its caller and keeps nothing.

Why: it may hold the content just erased.

<a id="view.states.cap"></a>
**view.states.cap** · MUST · ts — `RunStates` keeps up to `cap` runs and drops the least recently read past it.

<a id="view.states.cap.default"></a>
**view.states.cap.default** · MUST · ts — `cap` is 10 000 unless given.

<a id="view.kept.signature"></a>
**view.kept.signature** · MUST · types

Type: [`keptStates`](../../EXPORTS.md), [`KeptStates`](../../EXPORTS.md)

Why: so that what it keeps is forgotten as `RunStates`' is.

<a id="view.kinds.table"></a>
**view.kinds.table** · MUST · unchecked — Each row lists every key of the state but `head` that an event of the kind changes somewhere in the golden logs or the accepted transition cases.

<a id="view.kinds.covered"></a>
**view.kinds.covered** · MUST · ts — A test fails while a kind has no such event.
