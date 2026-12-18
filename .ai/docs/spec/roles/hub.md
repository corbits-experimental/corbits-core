# Role: hub

Generated from the rule records. Do not edit. Protocol 0.47.1.

A hub is a node served over HTTP: its door, its control plane and its workers.

## Contents

- [blob](#blob)
- [erase](#erase)
- [gate](#gate)
- [hub](#hub)
- [input](#input)
- [op](#op)
- [port](#port)
- [readers](#readers)
- [run](#run)
- [timer](#timer)
- [view](#view)
- [wire](#wire)
- [event](#event)
- [id](#id)
- [integrity](#integrity)
- [value](#value)
- [director-version](#director-version)
- [format](#format)

## blob

<a id="blob.bytes.put-first.http"></a>
**blob.bytes.put-first.http** · MUST · ts — Over HTTP, `PUT /runs/:id/blobs`, the raw bytes answers 201 `BlobDescriptor`: the bytes put into the run, named by the hub. The client: `start`, `push` and `answer` of a value holding `bytes(..)`.

<a id="blob.bytes.not-held.http"></a>
**blob.bytes.not-held.http** · MUST · rows — Over HTTP, an executor's `log-store.append` answers 409 `blob not held`. So does a start, an input or an answer naming bytes the run does not hold at the size it states.

## erase

<a id="erase.delete-run.retires.http"></a>
**erase.delete-run.retires.http** · MUST · rows — Over HTTP, `DELETE /runs/:id` answers 204: an ended run's, or a logless id's, blobs, inputs and log deleted. The client: `delete(runId)`.

<a id="erase.run.signature.http"></a>
**erase.run.signature.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase`, no body answers 204. The client: `erase(runId)`.

<a id="erase.refused.live.http"></a>
**erase.refused.live.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase`, `DELETE /runs/:id` answers 409 `run live`. The client: `erase(runId)`, `delete(runId)`.

<a id="erase.run.values-inline.http"></a>
**erase.run.values-inline.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase`, no body answers 409 `values inline`. The client: `erase(runId)`.

<a id="erase.values.signature.http"></a>
**erase.values.signature.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `{ values: [{ seq, path } \| { blob }] }` answers 204. The client: `erase(runId, values)`.

<a id="erase.values.in-use.http"></a>
**erase.values.in-use.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `{ values }` answers 409 `value in use`. The client: `erase(runId, values)`.

<a id="erase.values.refused.http"></a>
**erase.values.refused.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `{ values }` answers 400. The client: `erase(runId, values)`.

<a id="erase.unnamed.http"></a>
**erase.unnamed.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `{ unnamed: true }` answers 204. The client: `erase(runId, { unnamed: true })`.

<a id="erase.unnamed.fence.http"></a>
**erase.unnamed.fence.http** · MUST · ts — Over HTTP, `POST /runs/:id/erase` `{ unnamed: true }` answers 409 `run busy`. The client: `erase(runId, { unnamed: true })`.

<a id="erase.unnamed.no-except.http"></a>
**erase.unnamed.no-except.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `{ unnamed: true }` answers 400 `bad request`. The client: `erase(runId, { unnamed: true })`.

<a id="erase.delete-run.order.http"></a>
**erase.delete-run.order.http** · MUST · rows — Over HTTP, `DELETE /runs/:id` answers 204. The client: `delete(runId)`.

<a id="erase.delete-run.no-log.http"></a>
**erase.delete-run.no-log.http** · MUST · rows — Over HTTP, `DELETE /runs/:id` answers 404 `no such run`. The client: `delete(runId)`.

<a id="erase.delete-run.id-once.http"></a>
**erase.delete-run.id-once.http** · MUST · rows — Over HTTP, `POST /runs` answers 410. The client: `start(directorRef, { runId })`.

<a id="erase.retired.erase.http"></a>
**erase.retired.erase.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` answers 404. The client: `erase(runId)`.

<a id="erase.retired.no-log-left.http"></a>
**erase.retired.no-log-left.http** · MUST · rows — Over HTTP, `DELETE /runs/:id` answers 404. The client: `delete(runId)`.

<a id="erase.covered.reads-absent.http"></a>
**erase.covered.reads-absent.http** · MUST · rows — Over HTTP, `GET /runs/:id`, its events, stream and views answers . The client: `state(runId)`, `events(runId)`.

<a id="erase.bytes.read-absent.http"></a>
**erase.bytes.read-absent.http** · MUST · rows — Over HTTP, `GET /runs/:id/blobs/:blob`, an executor's `blobs.get` answers . The client: `bytes(runId).open(descriptor)`.

<a id="erase.whole.last.http"></a>
**erase.whole.last.http** · MUST · rows — Over HTTP, an executor's append answers 409 `run erased`.

<a id="erase.run.nothing-left.http"></a>
**erase.run.nothing-left.http** · MUST · rows — Over HTTP, `POST /runs/:id/inputs`, `/cancel` to a run erased whole answers 404 `no such run`.

<a id="erase.record.node-only.http"></a>
**erase.record.node-only.http** · MUST · rows — Over HTTP, an executor's append of `values.erased` answers 403.

## gate

<a id="gate.answered-by.http"></a>
**gate.answered-by.http** · MUST · rows — Over HTTP, `POST /runs/:id/gates/:gateId/answer` `GateAnswer` answers 202 (an `input.answer`). The client: `answer(gate, answer)`.

<a id="gate.open-gates.http"></a>
**gate.open-gates.http** · MUST · ts — Over HTTP, `GET /gates` `?runId&label.<name>` answers `OpenGate[]`: each a `GateView` with `runId`, `parentRunId?`, `directorRef`. The client: `gates({ runId?, labels? })`.

<a id="gate.check.refused.not-open.http"></a>
**gate.check.refused.not-open.http** · MUST · rows — Over HTTP, `POST /runs/:id/gates/:gateId/answer`, the `detail` saying `no open gate` answers 404 `not found`. The client: `answer(gate, answer)`.

<a id="gate.check.refused.unfit.http"></a>
**gate.check.refused.unfit.http** · MUST · rows — Over HTTP, `POST /runs/:id/gates/:gateId/answer` answers 400. The client: `answer(gate, answer)`.

<a id="gate.open-gates.given.http"></a>
**gate.open-gates.given.http** · MUST · ts — Over HTTP, `GET /gates` over `RunStates.live`, or `RunStates.tree` of `?runId` answers .

## hub

<a id="hub.imports.protocol-only"></a>
**hub.imports.protocol-only** · MUST · unchecked — The hub imports `@corbits-experimental/core-protocol` only; `apps/hub` wires the adapters.

<a id="hub.state.projection"></a>
**hub.state.projection** · MUST · unchecked — Every fact the hub serves is a projection of some run's log, read through the `logStore` port, or a fact of the `lease` and `inbox` ports.

<a id="hub.state.boot"></a>
**hub.state.boot** · MUST · ts — On boot the hub has nothing; on request it folds.

<a id="hub.state.kept"></a>
**hub.state.kept** · MUST · unchecked — Folded states are kept by run id in the protocol's `runStates`, read with `readState` ([view.states.state](node.md#view.states.state), [view.read.at-head](node.md#view.read.at-head), [view.read.past-cached](node.md#view.read.past-cached)).

<a id="hub.state.cap"></a>
**hub.state.cap** · MUST · unchecked — The hub keeps the 10,000 runs it read most recently ([view.states.cap](node.md#view.states.cap), [view.states.cap.default](node.md#view.states.cap.default)).

<a id="hub.state.dropped"></a>
**hub.state.dropped** · MUST · unchecked — A run the hub has dropped is folded from the start the next time it is read, as is a run after any erase or delete of it, whatever its outcome ([erase.forget](node.md#erase.forget)).

<a id="hub.state.no-database"></a>
**hub.state.no-database** · MUST · unchecked — There is no hub database.

<a id="hub.start.requested"></a>
**hub.start.requested** · MUST · rows — The hub starts a run with the protocol's `startRequested` over `startRun` ([run.start.requested](node.md#run.start.requested), [run.start.order](node.md#run.start.order), [run.start.no-fence](node.md#run.start.no-fence)).

<a id="hub.start.no-resolve"></a>
**hub.start.no-resolve** · MUST · rows — The hub cannot resolve directors; the executor that first holds the run decides `started` ([run.resolved.first](executor.md#run.resolved.first), [run.resolved.batch](executor.md#run.resolved.batch)).

<a id="hub.work.pull-only"></a>
**hub.work.pull-only** · MUST · unchecked — The hub never pushes to an executor and never knows which process an executor is.

<a id="hub.work.no-key"></a>
**hub.work.no-key** · MUST · rows — The hub seals what its executors append and spills it, so a worker holds no key.

<a id="hub.claim.reach"></a>
**hub.claim.reach** · MUST · rows — A claim offers only runs the credential reaches.

<a id="hub.claim.pool.trusted"></a>
**hub.claim.pool.trusted** · MUST · rows — A run in a pool (`run.started.pool`, [run.pool.offered](node.md#run.pool.offered)) is offered only to a credential whose `pools` lists it, a trusted credential serving `*` included.

<a id="hub.claim.operator"></a>
**hub.claim.operator** · MUST · rows — An operator that claims claims as a credential in no pool.

<a id="hub.claim.pages"></a>
**hub.claim.pages** · MUST · unchecked — A claim asks `inbox.waiting` and `lease.abandoned`, a page of each, the page doubling while what it could not offer fills one, until it has `max` runs or the stores have no more.

<a id="hub.claim.no-live-visit"></a>
**hub.claim.no-live-visit** · MUST · ts — A claim never visits the live runs, so it costs the same with ten live runs as with a million.

<a id="hub.claim.any-process"></a>
**hub.claim.any-process** · MUST · ts — A run started or sent an input through any hub process is offered at the next claim.

<a id="hub.claim.hold"></a>
**hub.claim.hold** · MUST · rows — A run another claim offered in the last second is held back from the next ([op.claim.hold](node.md#op.claim.hold)).

Why: Workers claiming at once do not all take the same runs.

<a id="hub.claim.hold.release"></a>
**hub.claim.hold.release** · MUST · rows — A release through this hub ends the hold.

<a id="hub.claim.hold.wakes"></a>
**hub.claim.hold.wakes** · MUST · rows — A held claim looks again when a hold runs out.

<a id="hub.claim.wait.bound"></a>
**hub.claim.wait.bound** · MUST · ts — A held claim that passed over a run whose work has yet to wait out its bound ([run.unserved.wait](node.md#run.unserved.wait)) also looks again when it will have, as no store changes then.

Why: A run nobody serves ends on time while workers of other pools hold claims open.

<a id="hub.listen.loop"></a>
**hub.listen.loop** · MUST · unchecked — Each hub process runs one listen loop over its inbox and lease (`Inbox.listen`, `Lease.listen`, [port.inbox.listen](inbox.md#port.inbox.listen), [port.lease.listen](lease.md#port.lease.listen)), and every held claim looks again when it wakes.

<a id="hub.listen.no-lost-change"></a>
**hub.listen.no-lost-change** · MUST · unchecked — The loop starts its next listen before it wakes the claims, and a claim subscribes before it looks, so a change between the two is never lost.

<a id="hub.listen.no-tick"></a>
**hub.listen.no-tick** · MUST · unchecked — There is no recheck tick beside the loop.

<a id="hub.served.window"></a>
**hub.served.window** · MUST · rows — The hub keeps, per credential, the directors its claims named in the last 30 s (a claim naming none serves every ref the credential serves).

<a id="hub.served.reach"></a>
**hub.served.reach** · MUST · rows — A run is served when such a claim's credential reaches it: its ref, its pool and its labels.

<a id="hub.served.still-started"></a>
**hub.served.still-started** · MUST · rows — A run a hub starts for an address no claim serves is still started.

Why: Workers may be on their way, or claim through another hub.

<a id="hub.served.report"></a>
**hub.served.report** · MUST · rows — The report of a run a hub starts for an address no claim serves says `waitingOn: "executor"`, with the address of each run of its tree no executor serves in `unserved`, `{ ref, pool? }` ([readers.report.unserved.addresses](node.md#readers.report.unserved.addresses)).

<a id="hub.served.quiet-start"></a>
**hub.served.quiet-start** · MUST · rows — A hub that has heard no claim since it started says nothing of the kind for its first 30 s.

<a id="hub.directors.shape"></a>
**hub.directors.shape** · MUST · rows — What a hub process heard, it answers at `POST /work/directors` (no body, or `{}`, [op.operator.directors](node.md#op.operator.directors)):

```ts
interface ServedDirectors {
  since: IsoTime; // when this hub process started listening
  executors: ServedExecutor[]; // one per credential heard, in the order first heard
}
interface ServedExecutor {
  executorId: ExecutorId;
  serves: string[]; // the credential's patterns
  pools?: Name[]; // the pools it lists
  scope?: Labels;
  directors?: DirectorId[]; // what its last claim named; absent, every ref it serves
  previous?: DirectorId[];
  claimedAt?: IsoTime; // its last claim this process answered
  refusals: ClaimRefusal[]; // its last five refused claims, newest last
}
interface ClaimRefusal {
  at: IsoTime;
  error: string; // the refusal's `error`, such as `unfit`
  detail: string; // its `detail`, which never holds a secret
}
```

<a id="hub.directors.one-process"></a>
**hub.directors.one-process** · MUST · ts — The answer is advice from one process: each hub process answers from its own memory, so behind several, ask each and join the answers; none persists.

<a id="hub.directors.no-choosing"></a>
**hub.directors.no-choosing** · MUST · unchecked — Choosing among executors by capability, preference or load is application code over this answer, not the hub's.

<a id="hub.door.pull-wait-max"></a>
**hub.door.pull-wait-max** · MUST · unchecked — The hub caps a pull's `waitMs` at 30 s ([op.pull.wait-cap](node.md#op.pull.wait-cap)).

<a id="hub.door.body-max"></a>
**hub.door.body-max** · MUST · rows — A request body is at most 64 MiB (413 beyond it, [wire.http.too-large](node.md#wire.http.too-large)); a blob's bytes are bounded by `maxBlobBytes` instead ([port.blobs.max](node.md#port.blobs.max)).

<a id="hub.blobs.sealed-as-stored"></a>
**hub.blobs.sealed-as-stored** · MUST · unchecked — The hub's log store is behind `withSpill`, outside its seal ([blob.spill.before-seal](node.md#blob.spill.before-seal)), so no value the hub would have spilled stays in a log where no erasure reaches it, and what is sealed is what is stored.

<a id="hub.duties.on-append"></a>
**hub.duties.on-append** · MUST · rows — After an accepted append that holds a `child.spawned`, a `child.cancelRequested`, a `timer.set` or a terminal event, and after it starts a run, the hub calls the protocol's `serveDuties` ([child.serve.signature](node.md#child.serve.signature)) on the run's folded state.

<a id="hub.duties.reads"></a>
**hub.duties.reads** · MUST · unchecked — Serving a run's duties, the hub reads each run's state with `readState` and starts children with `startRun` under its own id `hub`.

<a id="hub.duties.other-kinds"></a>
**hub.duties.other-kinds** · MUST · unchecked — An append that holds no `child.spawned`, `child.cancelRequested`, `timer.set` or terminal event reads no state for a duty.

Why: No other kind makes a duty.

<a id="hub.duties.claim-again"></a>
**hub.duties.claim-again** · MUST · rows — Every claim that looks at an abandoned run serves its duties again, before it asks whether its caller reaches the run.

Why: they are the node's whoever claims: a child that ended in a pool whose workers then left still reports its end to its parent.

<a id="hub.duties.claim-fails"></a>
**hub.duties.claim-fails** · MUST · unchecked — If serving an abandoned run's duties at a claim fails too, the run is not offered and the next claim tries again.

<a id="hub.duties.cause"></a>
**hub.duties.cause** · MUST · ts — Neither `{ ok: true, head, owed: true }` ([port.log.owed.node](node.md#port.log.owed.node)) nor the claim's answer carries the cause, so the hub tells it to its `onError` with the run's id.

<a id="hub.start.director-ref"></a>
**hub.start.director-ref** · MUST · rows — Directors are resolved by `directorRef` on the executor side; to the hub (and the protocol) a `directorRef` is a name, refused 400 saying why when it is none (`r[run.start.requested.checks.director-ref]`).

<a id="hub.start.labels-scope"></a>
**hub.start.labels-scope** · MUST · rows — The run's `run.started` records the body's `labels` with the caller's scope over them.

<a id="hub.start.pool-name"></a>
**hub.start.pool-name** · MUST · rows — The body's `pool` is a name (400 otherwise).

<a id="hub.start.pool-no-access"></a>
**hub.start.pool-no-access** · MUST · rows — Starting a run in a pool asks nothing of access.

Why: the caller may start the run, and the pool only says who runs it.

<a id="hub.inputs.input-id-message"></a>
**hub.inputs.input-id-message** · MUST · rows — An input posted to `POST /runs/:id/inputs` whose `data` names no `inputId` is refused with 400 "bad request" (`input: <kind> needs data.inputId, the event's id at its source, the same each time it is sent`, [op.operator.input-id](node.md#op.operator.input-id)).

Why: an id minted per delivery would append a retried post twice.

<a id="hub.inputs.cancel-closed"></a>
**hub.inputs.cancel-closed** · MUST · rows — `POST /runs/:id/cancel` refuses any key `CancelRequest` does not name (400, `<key> must be removed`), so nothing a caller sends is dropped unseen.

<a id="hub.sigs.door"></a>
**hub.sigs.door** · MUST · unchecked — A hub whose `authenticate` is a door that checks `sigs` identifies the caller from them; any other stores a claim, which a reader checks for itself ([run.sigs.claim](node.md#run.sigs.claim)).

<a id="hub.erase.grant"></a>
**hub.erase.grant** · MUST · rows — `POST /runs/:id/erase` and `DELETE /runs/:id` need an operator credential with `erase: true` (403 otherwise).

<a id="hub.erase.scoped"></a>
**hub.erase.scoped** · MUST · rows — `POST /runs/:id/erase` and `DELETE /runs/:id` are scoped as reads are (404 for a run the caller cannot see).

<a id="hub.erase.no-executor"></a>
**hub.erase.no-executor** · MUST · rows — An executor makes neither `POST /runs/:id/erase` nor `DELETE /runs/:id`.

<a id="hub.read.filled"></a>
**hub.read.filled** · MUST · ts — A read of a run (its report, events, stream and views) puts back the values its blobs hold.

<a id="hub.runs.erased-filter"></a>
**hub.runs.erased-filter** · MUST · ts — `?erased=true|false` lists only the runs erased whole, or only the others.

<a id="hub.runs.erased-page"></a>
**hub.runs.erased-page** · MAY · unchecked — A page of `?erased=true|false` may be short, or empty, and still carry a cursor.

Why: the store knows nothing of erasure.

<a id="hub.runs.lineage"></a>
**hub.runs.lineage** · MUST · rows — `?label.run.root=<id>` lists a run's lineage.

Why: every root run carries `run.root`, its own id, which its children and forks inherit.

<a id="hub.start.reserved-label"></a>
**hub.start.reserved-label** · MUST · rows — A start naming a label beginning `run.` is 400.

<a id="hub.erase.settles"></a>
**hub.erase.settles** · MUST · rows — The erase and delete routes settle the run they name, so a cancelled run whose pool has no worker ends within `CANCEL_SCHEDULE_TO_START_MS`, or its own bound, and `eraseRuns` and `deleteRuns` return:

```ts
import type { HubClient } from "@corbits-experimental/core-client";

// `client` holds an operator credential with `erase: true`.
export async function forget(
  client: HubClient,
  runId: string,
  subject: string,
) {
  await client.erase(runId); // one run
  await client.eraseRuns({ labels: { "run.root": runId } }); // its lineage
  return client.eraseRuns({
    labels: { subject },
    cancel: { reason: "erasure request" },
  });
}
```

<a id="hub.bytes.door"></a>
**hub.bytes.door** · MUST · rows — An operator hands a run media through the blob routes, under the same door as the run's other routes: a run it can see, or, for a put, a run id not yet started.

Why: so a start's trigger can name bytes put first.

<a id="hub.bytes.put"></a>
**hub.bytes.put** · MUST · ts — `PUT /runs/:id/blobs` takes the raw bytes with their media type as `Content-Type` and their size as `Content-Length`, or sent chunked, counted as they come, and answers 201 the `BlobDescriptor` the run's values name it by, its size the bytes counted.

<a id="hub.bytes.put.media-type"></a>
**hub.bytes.put.media-type** · MUST · ts — A `PUT /runs/:id/blobs` whose `Content-Type` is no media type is 400.

<a id="hub.bytes.get"></a>
**hub.bytes.get** · MUST · ts — `GET /runs/:id/blobs/:blob` answers the bytes as they stream, framed as the transport frames any body, the content's whole size as `Corbits-Blob-Size`.

<a id="hub.runs.row"></a>
**hub.runs.row** · MUST · rows — Each `GET /runs` row is a `RunRow`: the run's `RunStatusView`, whose `openGates` says how many gates it waits on, with `head`, how far its log has gone, and `waitingOn` as its own report says.

<a id="hub.feed.waits"></a>
**hub.feed.waits** · MUST · ts — `GET /feed` is the listing of `GET /runs` as a stream: it sends each page of runs that changed, then waits as a run's stream does and sends the next, for as long as the client stays.

<a id="hub.view.named"></a>
**hub.view.named** · MUST · rows — `GET /runs/:id/:view` answers one view of the state, named as the protocol's `VIEW_NAMES` names them.

<a id="hub.read.not-whole-log"></a>
**hub.read.not-whole-log** · MUST · unchecked — Neither `GET /runs/:id` nor `GET /runs/:id/:view` reads the whole log.

<a id="hub.gates.run"></a>
**hub.gates.run** · MUST · rows — `GET /runs/:id/gates` lists the run's open gates, each a `GateView` whose `request` is what to show the person.

<a id="hub.gates.tree.no-run"></a>
**hub.gates.tree.no-run** · MUST · ts — `GET /gates?runId=<id>` is 404 "no such run" for a run with no log.

<a id="hub.answer.queued"></a>
**hub.answer.queued** · MUST · rows — An answer to a gate with an answer to it already queued is 404 "not found", the `detail` saying `no open gate`.

<a id="hub.answer.pushed"></a>
**hub.answer.pushed** · MUST · rows — The hub pushes `input.answer { inputId, gateId, answer }` to the run's inbox with a fresh `inputId` and `answer.principal` set to the principal id of the token's holder, replacing any `principal` the body sent ([gate.principal.authenticated](node.md#gate.principal.authenticated)).

<a id="hub.inputs.answer-same"></a>
**hub.inputs.answer-same** · MUST · rows — An `input.answer` sent to `/runs/:id/inputs` is checked and stamped the same way as one sent to the answer route.

<a id="hub.bodies.protocol"></a>
**hub.bodies.protocol** · MUST · unchecked — Bodies are checked with the protocol's parsers and node procedures, never with the schema library itself:

| body                       | checked with                                                    |
| -------------------------- | --------------------------------------------------------------- |
| a start, a cancel, a claim | `parse` with `StartRequest`, `CancelRequest` and `ClaimRequest` |
| an input                   | `pushInput` with `acceptInput`, `cancelInput` or `answerInput`  |
| a run id                   | `findRun`                                                       |
| the ports                  | the request schemas and `parseAppendRequest`                    |

<a id="hub.refusal.words"></a>
**hub.refusal.words** · MUST · ts — A procedure's refusal answers as the protocol's `problemOf` says, its `detail` what to fix in the words `@corbits-experimental/core-local` throws for the same mistake.

<a id="hub.refusal.unknown-module"></a>
**hub.refusal.unknown-module** · MUST · rows — A module's input to a run whose director does not declare it is refused `run <id> declares no module <module>`.

<a id="hub.answers.bad-request"></a>
**hub.answers.bad-request** · MUST · rows — A bad body, id or query is 400 "bad request" with the parser's message (`input: data.origin must be ...`).

<a id="hub.answers.own"></a>
**hub.answers.own** · MUST · ts

| key            | when                                                   | answer | message                 |
| -------------- | ------------------------------------------------------ | ------ | ----------------------- |
| `unauthorized` | a caller neither a token nor `authenticate` identifies | 401    | "unauthorized"          |
| `forbidden`    | a call the credential's role does not allow            | 403    | "forbidden", saying why |
| `out-of-scope` | a run outside the caller's scope                       | 404    | "no such run"           |
| `no-such-view` | a view that is none                                    | 404    | "no such view"          |
| `not-found`    | any other path                                         | 404    | "not found"             |
| `abandoned`    | a call the request abandoned                           | 499    | no body                 |

<a id="hub.stream.from"></a>
**hub.stream.from** · MUST · ts — The stream sends its frames, from `?from` (default 1), then waits.

<a id="hub.stream.wakes"></a>
**hub.stream.wakes** · MUST · unchecked — An append through this hub wakes the stream, and the stream re-reads every 500 ms for appends through another.

<a id="hub.stream.head-last"></a>
**hub.stream.head-last** · MUST · ts — The stream sends a `head` frame before it ends too.

Why: a reader that folds up to each `head` only ever sees a state the run was in, never half an append.

<a id="hub.stream.idle"></a>
**hub.stream.idle** · MUST · rows — The stream sends a comment line when idle for 15 s.

<a id="hub.stream.ends"></a>
**hub.stream.ends** · MUST · ts — The stream ends after the run's terminal event (an outcome logged after it is not sent), when the client goes away, or when the hub is disposed.

<a id="hub.stream.past-end"></a>
**hub.stream.past-end** · MUST · ts — A stream from past the end of a run that has ended sends its `head` and ends.

<a id="hub.events.actor"></a>
**hub.events.actor** · MUST · rows — Each event's `actor.executorId` says which executor appended it: `hub` for `run.started`, the worker's id after.

<a id="hub.auth.tokens.first"></a>
**hub.auth.tokens.first** · MUST · rows — The credentials configured at wiring time, `tokens`, are tried first; a call no static token matches goes to `authenticate(presented)`, when the hub has one.

<a id="hub.auth.tokens.row"></a>
**hub.auth.tokens.row** · MUST · rows — Each row of `tokens` is an `id` and its secret: `token`, or `sha256`, the digest of the token.

<a id="hub.auth.tokens.digest"></a>
**hub.auth.tokens.digest** · MUST · rows — A `sha256` is `sha256-` and the lowercase hex of SHA-256 over the token's UTF-8, one digest or two while a token is rotated.

Why: A configuration file need not hold the token.

<a id="hub.auth.tokens.constant-time"></a>
**hub.auth.tokens.constant-time** · MUST · unchecked — A presented token is compared in constant time with every configured digest.

<a id="hub.auth.tokens.checked"></a>
**hub.auth.tokens.checked** · MUST · ts — Rows are checked when the hub is created: a missing or malformed field, two rows with one secret, or two executors with one id stops it.

<a id="hub.auth.tokens.error"></a>
**hub.auth.tokens.error** · MUST · ts — The error that stops a hub being created names the row and what to change, never the secret.

<a id="hub.auth.operator.recorded"></a>
**hub.auth.operator.recorded** · MUST · rows — An operator's `id` is who the hub records as having started a run, sent an input, answered a gate or erased a run.

<a id="hub.auth.operator.row"></a>
**hub.auth.operator.row** · MUST · rows — An operator's row is a `Caller` with its secret, `{ id, token | sha256, scope?, erase? }`.

<a id="hub.auth.operator.scope-checked"></a>
**hub.auth.operator.scope-checked** · MUST · rows — An operator row's `scope` is labels, held to the row ([hub.auth.scope.starts](#hub.auth.scope.starts), [hub.auth.scope.sees](#hub.auth.scope.sees)) and checked when the hub is created.

<a id="hub.auth.erase.caller"></a>
**hub.auth.erase.caller** · MUST · rows — Erasing and deleting need `erase: true` on the operator's row, or on the `Caller` `authenticate` answers (403 `forbidden` otherwise, [hub.erase.grant](#hub.erase.grant)); an executor never may ([hub.erase.no-executor](#hub.erase.no-executor)).

Why: Erasing and deleting destroy what nothing brings back.

<a id="hub.auth.executor.calls"></a>
**hub.auth.executor.calls** · MUST · rows — An `executor` may make the binding's calls ([op.binding.executor-only](node.md#op.binding.executor-only)) and read `/work/directors` only, as its credential allows.

<a id="hub.auth.executor.row"></a>
**hub.auth.executor.row** · MUST · rows — An executor's credential is:

```
{ id: Name, token | sha256, serves: Pattern[], spawns?: Pattern[], pools?: Name[], scope?: Labels }
```

<a id="hub.auth.executor.id"></a>
**hub.auth.executor.id** · MUST · rows — An executor credential's `id` names the executor (`hub` is the hub's own).

<a id="hub.auth.executor.serves"></a>
**hub.auth.executor.serves** · MUST · rows — `serves` lists the directors whose runs the credential reaches, by pattern, and must be given: `["*"]` is the explicit choice to trust it with every run.

Example `hub/executor-access.jsonl#a-credential-reaches-a-run-whose-directorref-a-pattern-its`:

```json
{
  "given": {
    "credential": { "id": "esp-bench", "serves": ["device/relay/*"] },
    "call": { "operation": "log-store.read", "body": { "runId": "victim" } },
    "facts": { "run": { "directorRef": "device/relay/bench-2", "head": 3 } }
  },
  "answer": "accepted"
}
```

<a id="hub.auth.executor.spawns"></a>
**hub.auth.executor.spawns** · MUST · rows — `spawns` lists the refs the credential's runs may start as children.

<a id="hub.auth.executor.spawns.default"></a>
**hub.auth.executor.spawns.default** · MUST · rows — By default a credential that serves `*` spawns anything and any other spawns nothing.

<a id="hub.auth.executor.pools"></a>
**hub.auth.executor.pools** · MUST · rows — `pools` lists the pools whose runs the credential takes, each by its exact name: no pattern, no wildcard, and no pool is implied by its id.

Example `hub/executor-access.jsonl#a-pool-is-listed-by-name-a-credential-listing-the-pool-s`:

```json
{
  "given": {
    "credential": {
      "id": "lab-worker",
      "serves": ["render"],
      "pools": ["lab/eu"]
    },
    "call": { "operation": "log-store.read", "body": { "runId": "render-1" } },
    "facts": {
      "run": { "directorRef": "render", "pool": "lab", "head": 4 },
      "holder": {
        "executorId": "lab-worker",
        "lease": 3,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="hub.auth.executor.scope"></a>
**hub.auth.executor.scope** · MUST · rows — An executor credential's `scope` is labels every run it reaches carries.

Example `hub/executor-access.jsonl#a-run-outside-a-credential-s-scope-is-no-such-run`:

```json
{
  "given": {
    "credential": {
      "id": "acme-worker",
      "serves": ["*"],
      "scope": { "tenant": "acme" }
    },
    "call": { "operation": "log-store.read", "body": { "runId": "victim" } },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "globex" },
        "head": 4
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="hub.auth.reach"></a>
**hub.auth.reach** · MUST · rows — A credential reaches a run when it serves the run's `directorRef`, the run is in no pool or in one `pools` lists, and the run carries its scope, as `run.started` names all three.

Example `hub/executor-access.jsonl#a-credential-listing-the-run-s-pool-acquires-it-as-its-own`:

```json
{
  "given": {
    "credential": {
      "id": "lab-worker",
      "serves": ["render"],
      "pools": ["lab"]
    },
    "call": {
      "operation": "lease.acquire",
      "body": {
        "runId": "render-1",
        "executorId": "lab-worker",
        "ttlMs": 30000
      }
    },
    "facts": { "run": { "directorRef": "render", "pool": "lab", "head": 4 } }
  },
  "answer": "accepted"
}
```

<a id="hub.auth.reach.pool-every"></a>
**hub.auth.reach.pool-every** · MUST · rows — The pool clause holds for every credential, one that serves `*` included ([run.pool.offered](node.md#run.pool.offered)).

Example `hub/executor-access.jsonl#a-pooled-run-is-no-such-run-to-a-credential-trusted-with`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": { "operation": "log-store.read", "body": { "runId": "render-1" } },
    "facts": {
      "run": { "directorRef": "render", "pool": "lab", "head": 4 },
      "holder": {
        "executorId": "lab-worker",
        "lease": 3,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

Why: Trusting a credential with every director is not placing it in every pool.

<a id="hub.auth.pools.no-widen"></a>
**hub.auth.pools.no-widen** · MUST · rows — `pools` widens nothing else: a credential that lists a pool still reaches only the refs it serves.

Example `hub/executor-access.jsonl#a-pool-does-not-widen-serves-a-credential-listing-the-pool`:

```json
{
  "given": {
    "credential": {
      "id": "lab-worker",
      "serves": ["deployer"],
      "pools": ["lab"]
    },
    "call": {
      "operation": "inbox.pull",
      "body": { "runId": "render-1", "max": 10 }
    },
    "facts": {
      "run": { "directorRef": "render", "pool": "lab", "head": 4 },
      "holder": {
        "executorId": "lab-worker",
        "lease": 3,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="hub.auth.pools.spawn-any"></a>
**hub.auth.pools.spawn-any** · MUST · rows — The runs of a credential that lists a pool spawn into any pool, as `spawns` allows their refs.

<a id="hub.auth.pools.name.tokens"></a>
**hub.auth.pools.name.tokens** · MUST · ts — A pool that is no name refuses the credential, from `tokens` when the hub is made.

<a id="hub.auth.pools.name.authenticate"></a>
**hub.auth.pools.name.authenticate** · MUST · ts — A pool that is no name refuses the credential, from `authenticate` when it answers.

<a id="hub.auth.door"></a>
**hub.auth.door** · MUST · rows — Every call an executor makes passes the door, the protocol's `executorRefusal(credential, call, facts)` ([op.door](node.md#op.door), [op.door.answers](node.md#op.door.answers)).

<a id="hub.auth.door.facts"></a>
**hub.auth.door.facts** · MUST · ts — The hub gathers the door's facts in one place: the run's `run.started` and head from its log, and the live lease from `lease.holder`.

<a id="hub.auth.door.facts.inputs"></a>
**hub.auth.door.facts.inputs** · MUST · rows — For an append that writes inputs, the door's facts are also the inbox's copies of them and the values its blobs hold.

<a id="hub.auth.reach.no-log"></a>
**hub.auth.reach.no-log** · MUST · rows — A run with no log is reached only by a credential that reaches every run, one that serves `*` with no scope (`r[op.door.answers.unreached]`, [op.operator.directors](node.md#op.operator.directors)).

Example `hub/executor-access.jsonl#a-run-with-no-log-is-no-such-run-to-a-credential-that-serves`:

```json
{
  "given": {
    "credential": { "id": "esp-bench", "serves": ["device/relay/*"] },
    "call": {
      "operation": "lease.acquire",
      "body": { "runId": "victim", "executorId": "esp-bench", "ttlMs": 60000 }
    },
    "facts": {}
  },
  "answer": { "refused": { "code": "no such run" } }
}
```

<a id="hub.auth.door.live-lease"></a>
**hub.auth.door.live-lease** · MUST · rows — An executor writes only under the live lease, its own: an append (fencing included), a renew and a release name the lease `lease.holder` gives, held by its id.

Example `hub/executor-access.jsonl#the-holder-renews-its-lease`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": {
      "operation": "lease.renew",
      "body": { "runId": "victim", "lease": 2, "ttlMs": 60000 }
    },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": "accepted"
}
```

Why: An append or renew otherwise is answered as the port answers a lost lease (`r[op.door.answers.append-lease-lost]`), so an honest executor takes the path it takes when a store fences it out.

<a id="hub.auth.door.live-lease.holds"></a>
**hub.auth.door.live-lease.holds** · MUST · rows — An executor's pull, ack and blob put need its id to hold the run (`r[op.door.answers.lease-lost]`).

Example `hub/executor-access.jsonl#the-holder-calls-inbox-pull`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": {
      "operation": "inbox.pull",
      "body": { "runId": "victim", "max": 10 }
    },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": "accepted"
}
```

<a id="hub.auth.door.past-head-first"></a>
**hub.auth.door.past-head-first** · MUST · rows — An append past the head is `SequenceConflict` before anything in it is judged (`r[op.door.answers.past-head]`).

<a id="hub.auth.door.input-copy"></a>
**hub.auth.door.input-copy** · MUST · rows — Each input an append writes is the inbox's copy of that input, in its stored form (403 otherwise, `r[op.door.answers.input-not-held]`).

<a id="hub.auth.door.refused-names"></a>
**hub.auth.door.refused-names** · MUST · rows — An `input.refused` names an input the inbox holds, by id and kind (403 otherwise).

<a id="hub.auth.door.own-inputs"></a>
**hub.auth.door.own-inputs** · MUST · rows — The hub's own inputs, a timer's firing, a child's end, a parent's cancel and a value it spilled, pass the same way as any input the inbox holds.

Why: The hub pushed each to the inbox.

<a id="hub.auth.door.retry"></a>
**hub.auth.door.retry** · MUST · rows — A retried append, at a head it already passed, writes nothing and is not judged.

<a id="hub.auth.door.transitions"></a>
**hub.auth.door.transitions** · MUST · rows — The run's transition rules hold over each event, its values put back, as the executor judged it (`r[op.door.answers.invalid-transition]`).

<a id="hub.auth.blob.named"></a>
**hub.auth.blob.named** · MUST · unchecked — A blob anyone puts, executor or operator, is named by the hub's store, on every hub, signing or not ([blob.bytes.node-names](node.md#blob.bytes.node-names)).

Why: A log never names content its store holds under another name, and an event's proof vouches for the blobs it names.

<a id="hub.auth.append.order"></a>
**hub.auth.append.order** · MUST · ts — An append is taken in one order: authenticate the caller, parse the body (400), the door's rules (403, 404, 409, `LeaseLost`, `SequenceConflict`), the node's spilling and measuring (`TooLarge`), then the seal, and only then `logStore.append`.

<a id="hub.auth.append.refused-unsealed"></a>
**hub.auth.append.refused-unsealed** · MUST · ts — Nothing a later step of an append would refuse is sealed, and nothing refused reaches the store.

<a id="hub.auth.refusal.no-secret"></a>
**hub.auth.refusal.no-secret** · MUST · rows — A refusal's `detail` never names a token, a digest or another executor's lease ([wire.token.never-shown](node.md#wire.token.never-shown)).

<a id="hub.auth.one-credential"></a>
**hub.auth.one-credential** · MUST · ts — Two processes presenting one credential are one executor to the door and to the lease: either may renew or release what the other holds.

<a id="hub.auth.authenticate.presented"></a>
**hub.auth.authenticate.presented** · MUST · ts — `authenticate` is given what the caller presented, whatever transport carried it: `{ token? }`, and on the operator API the HTTP `request` too.

Why: It is the one place an application in front of the hub, which already knows its users from its own sessions, identifies the caller.

<a id="hub.auth.authenticate.caller"></a>
**hub.auth.authenticate.caller** · MUST · rows — `authenticate` answers a `Caller`, `{ id, scope? }`, `id` the caller's principal id, who calls as an operator.

<a id="hub.auth.authenticate.executor"></a>
**hub.auth.authenticate.executor** · MUST · rows — `authenticate` answers an executor, `{ role: "executor", id, serves, spawns?, pools?, scope? }`, held to its credential as a configured one is.

<a id="hub.auth.authenticate.broken"></a>
**hub.auth.authenticate.broken** · MUST · ts — An executor `authenticate` answers that breaks the rules of a configured credential is a 500, told to `onError`.

<a id="hub.auth.authenticate.refused.bare"></a>
**hub.auth.authenticate.refused.bare** · MUST · ts — `authenticate` answering undefined is a bare 401 (`{ error: "unauthorized" }`): with no reason, nothing is said.

<a id="hub.auth.authenticate.refused.reason"></a>
**hub.auth.authenticate.refused.reason** · MUST · ts — `authenticate` answering `{ refused: string }` is a 401 whose `detail` is that reason (`the session expired`).

<a id="hub.auth.authenticate.every-call"></a>
**hub.auth.authenticate.every-call** · MUST · rows — `authenticate` is asked on every call, so a credential it stops answering for is refused at its next call, on the same connection or any other ([wire.credential.every-call](node.md#wire.credential.every-call)).

<a id="hub.auth.authenticate.run-offered"></a>
**hub.auth.authenticate.run-offered** · MUST · rows — A run held by an executor whose credential `authenticate` stopped answering for is offered to another once its lease runs out.

<a id="hub.auth.no-sessions"></a>
**hub.auth.no-sessions** · MUST · unchecked — The hub has no sessions, users or roles of its own.

<a id="hub.auth.scope.starts"></a>
**hub.auth.scope.starts** · MUST · rows — Every run a scoped caller starts carries its scope's labels, over any the body names.

<a id="hub.auth.scope.starts.contradiction"></a>
**hub.auth.scope.starts.contradiction** · MUST · rows — A start whose body names one of the caller's scope's labels with another value is 403 (`label tenant is globex for this caller`).

<a id="hub.auth.scope.sees"></a>
**hub.auth.scope.sees** · MUST · rows — A scoped caller sees only runs carrying its scope: any other run is 404 "no such run" to it, for reading, streaming, sending an input, answering or cancelling.

<a id="hub.auth.scope.start-exists"></a>
**hub.auth.scope.start-exists** · MUST · rows — A scoped caller's start naming the id of a run outside its scope is 409 "run exists" with no detail.

<a id="hub.auth.scope.lists"></a>
**hub.auth.scope.lists** · MUST · rows — A scoped caller's `GET /runs`, `GET /feed` and `GET /gates` list only runs carrying its scope.

<a id="hub.auth.scope.label-filter"></a>
**hub.auth.scope.label-filter** · MUST · rows — A `label.<name>` that contradicts the caller's scope is 403.

<a id="hub.auth.scope.no-port"></a>
**hub.auth.scope.no-port** · MUST · rows — An operator with a scope calls no port and no claim (403).

Why: The ports reach every run.

<a id="hub.auth.scope.tenancy"></a>
**hub.auth.scope.tenancy** · MUST · rows — Tenancy is a scope: two tenants of one hub, each scoped to its `tenant` label, cannot start, read, answer or cancel each other's work (example `13-who-a-run-is-for/03-two-tenants-one-hub`).

<a id="hub.shape.create"></a>
**hub.shape.create** · MUST · unchecked — `packages/hub` exports `createHub(options: HubOptions): Hub`.

<a id="hub.shape.options"></a>
**hub.shape.options** · MUST · unchecked — `HubOptions = { ports: HubPorts; tokens?: HubTokens; authenticate?: Authenticate; transports?: ServerTransport[]; clock?; ids?; integrity?: IntegrityScheme; spill?: SpillOptions; maxBlobBytes?: number; onError?: (error: unknown, runId?: RunId) => void }`.

<a id="hub.shape.options.credentials"></a>
**hub.shape.options.credentials** · MUST · ts — `HubOptions` is given with `tokens`, `authenticate` or both.

<a id="hub.shape.ports"></a>
**hub.shape.ports** · MUST · unchecked — `HubPorts = Pick<Ports, "logStore" | "lease" | "inbox"> & Partial<Pick<Ports, "blobs">>`.

<a id="hub.shape.ports.blobs"></a>
**hub.shape.ports.blobs** · MUST · rows — With no `blobs`, the hub has one in memory; `spill` is its threshold ([blob.spill.threshold](node.md#blob.spill.threshold)); `maxBlobBytes` the most content one put takes, 64 MiB unless given ([port.blobs.max](node.md#port.blobs.max)).

<a id="hub.shape.tokens"></a>
**hub.shape.tokens** · MUST · rows — `HubTokens = { operator?: OperatorToken[]; executor?: ExecutorToken[] }`, `Secret = { token: string } | { sha256: string | [string, string] }`, `OperatorToken = Caller & Secret`, `ExecutorToken = ExecutorCredential & Secret`.

<a id="hub.shape.authenticate"></a>
**hub.shape.authenticate** · MUST · unchecked — `Authenticate = (presented: Presented) => Caller | ExecutorCaller | Refused | undefined | Promise<...>`, `Caller = { id: string; scope?: Labels; erase?: true }`, `ExecutorCaller = ExecutorCredential & { role: "executor" }` and `Refused = { refused: string }`.

<a id="hub.shape.clock"></a>
**hub.shape.clock** · MUST · rows — The clock stamps `run.started` and times the hold on an offered run and the refs claims named.

<a id="hub.shape.ids"></a>
**hub.shape.ids** · MUST · ts — `ids` mints run, event and input ids.

<a id="hub.shape.integrity"></a>
**hub.shape.integrity** · MUST · ts — With `integrity` the hub puts its log store behind `withIntegrity`, the node's door, which links and, when the scheme signs, proves every event the hub appends: a worker's, sent bare, its `run.started` and the children it starts.

<a id="hub.shape.integrity.none"></a>
**hub.shape.integrity.none** · MUST · rows — Without `integrity` the hub seals nothing; an executor's append that carries `prev` or `proof` is still refused ([integrity.seals.executor-refused](#integrity.seals.executor-refused)).

<a id="hub.shape.on-error"></a>
**hub.shape.on-error** · MUST · ts — Where the answer does not carry the cause (a 500, an append answered `owed`, a run a claim could not offer), the hub tells it to `onError`.

Why: A hub only answers requests, so each of its failures is an answer.

<a id="hub.shape.hub"></a>
**hub.shape.hub** · MUST · unchecked — `Hub` is `{ fetch(input: Request | string, init?: RequestInit): Promise<Response>; handle: Handle; connect(token: string): { endpoint; token; fetch } } & AsyncDisposable`, its `fetch` shaped like the global one.

<a id="hub.shape.transports"></a>
**hub.shape.transports** · MUST · ts — `handle` is the node's one entry for a call of the binding ([wire.transport.hub](#wire.transport.hub)), which `fetch` hands every HTTP call and each of `transports`, served when the hub is made, every call it receives.

<a id="hub.shape.connect"></a>
**hub.shape.connect** · MUST · ts — `connect` gives what a client, a worker or remote ports in the same process take to reach the hub as `token`'s holder, its `fetch` the hub's, so its `endpoint`, `http://localhost`, names no socket.

<a id="hub.shape.dispose"></a>
**hub.shape.dispose** · MUST · ts — Disposing the hub ends the event streams and long polls it holds open and stops its transports.

Why: so the server in front of it can stop.

<a id="hub.shape.router"></a>
**hub.shape.router** · MAY · unchecked — Hono is allowed as the router.

<a id="hub.shape.ws"></a>
**hub.shape.ws** · MUST · ts — `createServerTransportWebSocket({ port?, hostname?, tls?, maxUnreadBytes? })` is the WebSocket transport's node half: given to `transports`, it serves the binding on a socket of its own, and its `endpoint` names it once served.

<a id="hub.shape.ws.defaults"></a>
**hub.shape.ws.defaults** · MUST · ts — The WebSocket transport's socket is `localhost` and a port the system picks unless given; `wss:` with `tls: { cert, key }`.

<a id="hub.shape.ws.unread"></a>
**hub.shape.ws.unread** · MUST · ts — `maxUnreadBytes` bounds the bytes of puts one connection holds that the store has not read, past which the transport closes the connection ([wire.ws.closes](node.md#wire.ws.closes)).

<a id="hub.shape.ws.unread.default"></a>
**hub.shape.ws.unread.default** · MUST · unchecked — `maxUnreadBytes` is `MAX_BLOB_BYTES` unless given, and a hub given a larger `maxBlobBytes` gives its transport as much.

<a id="hub.auth.door.no-retire"></a>
**hub.auth.door.no-retire** · MUST · rows — An executor's release never retires a run's lease, even one it holds: a release with `retire` is 403 `forbidden`, retiring being the node's alone.

Example `hub/executor-access.jsonl#an-executor-may-not-retire-a-run-s-lease-even-holding-it`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": {
      "operation": "lease.release",
      "body": { "runId": "victim", "lease": 2, "retire": true }
    },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": { "refused": { "code": "forbidden" } }
}
```

<a id="hub.auth.door.acquire-own"></a>
**hub.auth.door.acquire-own** · MUST · rows — An executor acquires a run's lease as the id its credential names, which the door lets through for a run the credential reaches.

Example `hub/executor-access.jsonl#a-credential-acquires-as-its-own-id`:

```json
{
  "given": {
    "credential": { "id": "laptop", "serves": ["*"] },
    "call": {
      "operation": "lease.acquire",
      "body": { "runId": "victim", "executorId": "laptop", "ttlMs": 60000 }
    },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      }
    }
  },
  "answer": "accepted"
}
```

<a id="hub.auth.door.read-unheld"></a>
**hub.auth.door.read-unheld** · MUST · rows — An executor reads the log of a run its credential reaches without holding the run's lease, whoever holds it.

Example `hub/executor-access.jsonl#a-read-needs-no-lease`:

```json
{
  "given": {
    "credential": { "id": "esp", "serves": ["*"] },
    "call": { "operation": "log-store.read", "body": { "runId": "victim" } },
    "facts": {
      "run": {
        "directorRef": "deployer",
        "labels": { "tenant": "acme" },
        "head": 10
      },
      "holder": {
        "executorId": "laptop",
        "lease": 2,
        "expiresAt": "2026-12-11T10:01:00.000Z"
      }
    }
  },
  "answer": "accepted"
}
```

<a id="hub.auth.door.claim-unnamed"></a>
**hub.auth.door.claim-unnamed** · MUST · rows — A claim names no run, so the door lets it through; which runs it offers is judged by the credential's reach ([hub.claim.reach](#hub.claim.reach)).

Example `hub/executor-access.jsonl#a-claim-names-no-run-so-the-door-lets-it-through-it-offers`:

```json
{
  "given": {
    "credential": {
      "id": "lab/bench-1",
      "serves": ["report"],
      "pools": ["lab"]
    },
    "call": { "operation": "work.claim", "body": { "format": 1, "max": 4 } },
    "facts": {}
  },
  "answer": "accepted"
}
```

<a id="hub.read.filled.http"></a>
**hub.read.filled.http** · MUST · unchecked — Over HTTP, events, the stream, the report and the views, read filled (`filledLog`) answers .

## input

<a id="input.cancel-input.signature.http"></a>
**input.cancel-input.signature.http** · MUST · rows — Over HTTP, `POST /runs/:id/cancel` `{ reason, sigs? }` answers 202 (an `input.cancel`). The client: `cancel(runId, { reason, sigs? })`.

<a id="input.accept.refused.ended.http"></a>
**input.accept.refused.ended.http** · MUST · rows — Over HTTP, `POST /runs/:id/inputs`, `/cancel` answers 409 `run ended`.

<a id="input.push.closed.http"></a>
**input.push.closed.http** · MUST · ts — Over HTTP, an input that raced the erasure, refused by the run's closed inbox, answers 404 `no such run`.

<a id="input.push.accept.http"></a>
**input.push.accept.http** · MUST · rows — Over HTTP, `POST /runs/:id/inputs` (`acceptInput`), `/cancel` (`cancelInput`), `/gates/:gateId/answer` (`answerInput`) answers 202.

<a id="input.push.principal.http"></a>
**input.push.principal.http** · MUST · rows — Over HTTP, the same, `principal` set to the caller the server authenticated answers 202.

<a id="input.push.find-run.http"></a>
**input.push.find-run.http** · MUST · rows — Over HTTP, `:id` resolved with `findRun` answers .

## op

<a id="op.started.http"></a>
**op.started.http** · MUST · ts — Over HTTP, `POST /runs` `StartRequest` answers 201 `{ runId }`. The client: `start(directorRef, { input \| trigger, runId?, hash?, labels?, sigs?, pool? })`.

<a id="op.operator.input-id.http"></a>
**op.operator.input-id.http** · MUST · rows — Over HTTP, `POST /runs/:id/inputs` `NewInput`, its `inputId` required answers 202. The client: `push(runId, input)`, `send(runId, text)`.

<a id="op.runs-page.http"></a>
**op.runs-page.http** · MUST · rows — Over HTTP, `GET /runs` `?cursor&limit&order&live&erased&label.<name>` answers `RunsPage`: `{ runs: RunRow[], cursor? }`. The client: `runs({ cursor?, limit?, order?, live?, erased?, labels? })`; `eraseRuns(..)`, `deleteRuns(..)`.

<a id="op.operator.feed.http"></a>
**op.operator.feed.http** · MUST · ts — Over HTTP, `GET /feed` `?after&label.<name>` answers SSE, one `runs` frame per `RunsPage` of runs that changed. The client: `feed({ after?, labels?, signal? })`.

<a id="op.operator.report.http"></a>
**op.operator.report.http** · MUST · rows — Over HTTP, `GET /runs/:id` answers `RunReport`, its `state` a `ServedState`. The client: `state(runId)`; `run(runId, { signal? })`.

<a id="op.operator.stored.http"></a>
**op.operator.stored.http** · MUST · rows — Over HTTP, `GET /runs/:id/events` `?from&limit&stored` answers `Event[]`, filled; with `stored`, as the log holds them. The client: `events(runId, { from?, limit?, stored? })`.

<a id="op.operator.stream.http"></a>
**op.operator.stream.http** · MUST · ts — Over HTTP, `GET /runs/:id/stream` `?from`, `Last-Event-ID` answers SSE, one `event` frame per log entry and a `head` frame per batch. The client: `stream(runId, { from?, signal? })`.

<a id="op.erase-request.http"></a>
**op.erase-request.http** · MUST · rows — Over HTTP, `POST /runs/:id/erase` `EraseRequest?` answers 204: an ended run's values erased, those named, or blobs nothing names. The client: `erase(runId, values?)`.

<a id="op.operator.directors.http"></a>
**op.operator.directors.http** · MUST · rows — Over HTTP, `POST /work/directors` answers `ServedDirectors`: what this hub process heard from its executors. The client: `directors()`.

<a id="op.bytes.refused.stated-over.http"></a>
**op.bytes.refused.stated-over.http** · MUST · ts — Over HTTP, `PUT /runs/:id/blobs`, its `Content-Length` over `maxBlobBytes`, before a byte is read answers 413.

<a id="op.bytes.refused.counted-over.http"></a>
**op.bytes.refused.counted-over.http** · MUST · ts — Over HTTP, `PUT /runs/:id/blobs` sent chunked, once the bytes pass `maxBlobBytes` answers 413.

<a id="op.bytes.refused.no-such-blob.http"></a>
**op.bytes.refused.no-such-blob.http** · MUST · ts — Over HTTP, `GET /runs/:id/blobs/:blob`, a blob the run does not hold answers 404 `no such blob`.

<a id="op.operator.client-security.http"></a>
**op.operator.client-security.http** · MUST · ts — Over HTTP, answers . The client: `createHubClient({ endpoint, insecure?, ca?, pin? })`.

## port

<a id="port.blobs.put.ended.http"></a>
**port.blobs.put.ended.http** · MUST · ts — Over HTTP, `PUT /runs/:id/blobs` sent chunked, kept only once the last chunk came answers .

<a id="port.blobs.get.range.http"></a>
**port.blobs.get.range.http** · MUST · ts — Over HTTP, `GET /runs/:id/blobs/:blob` with `?offset&length`, that range of the bytes, clamped to the content answers . The client: `bytes(runId).open(descriptor, range)`.

## readers

<a id="readers.report.unserved.http"></a>
**readers.report.unserved.http** · MUST · rows — Over HTTP, `GET /runs/:id` answers . The client: `state(runId)`.

<a id="readers.settled.run-stops.http"></a>
**readers.settled.run-stops.http** · MUST · ts — Over HTTP, `GET /runs/:id`, its stream answers . The client: `run(runId, { signal? })`.

<a id="readers.report.served"></a>
**readers.report.served** · MUST · rows — `runReport` is what the hub serves at `GET /runs/:id`.

## run

<a id="run.start.requested.answers.exists.http"></a>
**run.start.requested.answers.exists.http** · MUST · rows — Over HTTP, `POST /runs` answers 409 `run exists`. The client: `start(directorRef, { runId })`.

<a id="run.start.requested.answers.deleted.http"></a>
**run.start.requested.answers.deleted.http** · MUST · rows — Over HTTP, `POST /runs` answers 410 `run deleted`. The client: `start(directorRef, { runId })`.

<a id="run.pool.offered.http"></a>
**run.pool.offered.http** · MUST · rows — Over HTTP, `POST /work/claim` answers .

<a id="run.unserved.when.claim.http"></a>
**run.unserved.when.claim.http** · MUST · ts — Over HTTP, `POST /work/claim` answers .

<a id="run.unserved.when.routes.http"></a>
**run.unserved.when.routes.http** · MUST · ts — Over HTTP, `POST /runs/:id/cancel`, `POST /runs/:id/erase` and `DELETE /runs/:id` settle the run they name. The client: `cancel(runId)`, `erase(runId)` and `delete(runId)`.

<a id="run.sigs.too-large.http"></a>
**run.sigs.too-large.http** · MUST · ts — Over HTTP, a start, a cancel, an answer or an input whose signatures leave an event no room answers 413 saying so, whatever the blob store.

<a id="run.start.requested.http"></a>
**run.start.requested.http** · MUST · rows — Over HTTP, `POST /runs` answers 201.

<a id="run.principal.hub.http"></a>
**run.principal.hub.http** · MUST · rows — Over HTTP, `POST /runs`, `principal` replaced with the caller the server authenticated answers 201.

<a id="run.principal.hub"></a>
**run.principal.hub** · MUST · rows — A hub writes the caller it authenticated as the `principal` of `run.started`, whatever the request said.

## timer

<a id="timer.queued.http"></a>
**timer.queued.http** · MUST · rows — Over HTTP, an executor's `log-store.append` of a `timer.set` answers .

<a id="timer.queued"></a>
**timer.queued** · MUST · rows — A node of many processes, the hub, queues the firing as soon as the `timer.set` is appended, and the inbox holds it back until its time by the inbox's clock.

<a id="timer.outlives"></a>
**timer.outlives** · MUST · ts — No process of a node of many processes holds a wakeup, and the firing outlives them all.

<a id="timer.taken-back.cleared"></a>
**timer.taken-back.cleared** · MUST · rows — A node of many processes acks `_timer-<timerId>` for each `timer.cleared` an append holds, before it serves the append's duties.

Why: the state cannot say which firings were queued.

## view

<a id="view.names.http"></a>
**view.names.http** · MUST · rows — Over HTTP, `GET /runs/:id/:view`, a name in `VIEW_NAMES` answers that view of `RunState`. The client: `view(runId, view)`.

<a id="view.status.erased.http"></a>
**view.status.erased.http** · MUST · rows — Over HTTP, `GET /runs`, a row's `erased` answers . The client: `runs()`.

## wire

<a id="wire.http.range.http"></a>
**wire.http.range.http** · MUST · ts — Over HTTP, `GET /runs/:id/blobs/:blob` `?offset&length` answers the raw bytes, or the range of them; 404 `no such blob`. The client: `bytes(runId).open(descriptor, range?)`.

<a id="wire.http.bytes.headers.http"></a>
**wire.http.bytes.headers.http** · MUST · ts — Over HTTP, `GET /runs/:id/blobs/:blob`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` answers .

<a id="wire.endpoint.judged.http"></a>
**wire.endpoint.judged.http** · MUST · ts — Over HTTP, answers . The client: `createHubClient(..)` throws.

<a id="wire.transport.hub"></a>
**wire.transport.hub** · MUST · ts — The hub's entry is `hub.handle`; its `fetch` serves the HTTP transport and hands each call to it, and `transports` adds others.

<a id="wire.endpoint.loopback.in-process"></a>
**wire.endpoint.loopback.in-process** · MUST · ts — In-process (`hub.connect`) is loopback.

## event

<a id="event.depth.body.http"></a>
**event.depth.body.http** · MUST · rows — Over HTTP, every request (the codec refuses it) answers 400.

<a id="event.integer.wire.http"></a>
**event.integer.wire.http** · MUST · rows — Over HTTP, every request (`conformance/wire/integers.jsonl`) answers 400.

## id

<a id="id.node-prefix.executor-event.http"></a>
**id.node-prefix.executor-event.http** · MUST · rows — Over HTTP, an executor's `log-store.append` answers 400.

## integrity

<a id="integrity.seals.executor-refused.http"></a>
**integrity.seals.executor-refused.http** · MUST · rows — Over HTTP, an executor's `log-store.append` answers 403.

<a id="integrity.seals.executor-refused"></a>
**integrity.seals.executor-refused** · MUST · rows — An executor's append that carries `prev` or `proof` is refused at a hub's door.

## value

<a id="value.too-large.append.http"></a>
**value.too-large.append.http** · MUST · unchecked — Over HTTP, an executor's `log-store.append` answers `{ ok: false, error: "TooLarge", index }`.

## director-version

<a id="director-version.claim.offered"></a>
**director-version.claim.offered** · MUST · rows — The hub offers a worker a run only if `pickDirector` over the `directors` and `previous` its claim names resolves the run.

## format

<a id="format.unknown.hub"></a>
**format.unknown.hub** · MUST · ts — A hub answers the `unsupported-format` refusal as 409 `unsupported format`.

<a id="format.negotiated.hub"></a>
**format.negotiated.hub** · MUST · rows — A hub refuses the claim of a worker that writes a format above the one it reads.
