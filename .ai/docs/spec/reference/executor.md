# Reference: executor

Generated from the rule records. Do not edit. Protocol 0.49.1.

`@corbits-experimental/core-executor`, the reference executor. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [executor](#executor)

## executor

<a id="executor.conformance"></a>
**executor.conformance** · MUST · ts — `@corbits-experimental/core-executor` passes `executorCases` over `createExecutor` ([port.suites.passes](protocol.md#port.suites.passes)), on the memory adapters for the log store and inbox.

<a id="executor.imports"></a>
**executor.imports** · MUST · ts — `@corbits-experimental/core-executor` imports `@corbits-experimental/core-protocol` and nothing else from the workspace.

<a id="executor.create"></a>
**executor.create** · MUST · unchecked — `createExecutor(options: ExecutorOptions): Executor`, the protocol's `ExecutorFactory` ([exec.factory](protocol.md#exec.factory)), returns `{ run(runId), stop() }`.

<a id="executor.no-start"></a>
**executor.no-start** · MUST · unchecked — There is no `start`: a node starts a run with `startRun` ([run.start.order](../roles/node.md#run.start.order)) and then calls `run`.

<a id="executor.no-policy"></a>
**executor.no-policy** · MUST · unchecked — Retry policy, compaction policy, supervision and scheduling are decisions a `Director` makes and records; the executor has no opinion about them.

<a id="executor.defaults.lease-ttl"></a>
**executor.defaults.lease-ttl** · MUST · ts — `leaseTtlMs` is 30 s unless given.

<a id="executor.defaults.clock-ids"></a>
**executor.defaults.clock-ids** · MUST · ts — `clock` is the time now and `ids` a UUID per id unless given.

<a id="executor.id.given"></a>
**executor.id.given** · MUST · ts — The executor's `executorId` is given: on a hub, the one `work.identity` answers its worker before it claims ([op.identity](../roles/node.md#op.identity), [op.identity.first](../roles/executor.md#op.identity.first)), which the hub holds every acquire and every event's actor to (`not-this-executor`, `hub-not-this-executor`).

<a id="executor.event-id.other"></a>
**executor.event-id.other** · MAY · unchecked — An event id is opaque ([id.scope](../common/id.md#id.scope)); another executor may mint them as `<lease>-<seq>`, such as `7-12`, and never one beginning `_`, which is the node's ([id.node-prefix.node-only](../roles/node.md#id.node-prefix.node-only)).

Why: `<lease>-<seq>` is unique since a lease is the run's alone and a seq is the log's.

<a id="executor.lease.renew-half"></a>
**executor.lease.renew-half** · MUST · unchecked — The executor renews the lease at half the TTL ([exec.lease.renew](../roles/executor.md#exec.lease.renew)).

<a id="executor.lease.refused-dropped"></a>
**executor.lease.refused-dropped** · MUST · ts — A lease the store refused (a renewal answered lost, an append fenced out) is dropped.

<a id="executor.keeps.state"></a>
**executor.keeps.state** · MUST · ts — The executor keeps the last state of each run it drove and did not finish, so the next `run` reads only what was appended since (`readState`, [exec.cycle.read](protocol.md#exec.cycle.read)).

<a id="executor.keeps.state.busy"></a>
**executor.keeps.state.busy** · MUST · ts — A run found `busy` keeps the state the executor kept of it; one it answers `refused` keeps none.

<a id="executor.keeps.state.dropped"></a>
**executor.keeps.state.dropped** · MUST · ts — The kept state is dropped when the run ends, its director is unresolved or the fence finds a newer lease current.

<a id="executor.keeps.cold"></a>
**executor.keeps.cold** · MUST · ts — A cold executor folds from 1.

<a id="executor.keeps.envelopes"></a>
**executor.keeps.envelopes** · MUST · rows — The executor also keeps, for the life of the process, the envelopes a seal returned until a delivery hands them over ([port.ops.transient](protocol.md#port.ops.transient)); losing one is the retryable `envelope-lost` ([port.isolation.deliver.envelope-lost](../roles/isolation.md#port.isolation.deliver.envelope-lost)).

<a id="executor.blobs.filled"></a>
**executor.blobs.filled** · MUST · ts — Given `ports.blobs`, the executor reads every run filled and fills each input it pulls ([input.fill](../roles/executor.md#input.fill)).

<a id="executor.too-large.input"></a>
**executor.too-large.input** · MUST · ts — A pulled input that could not fit even with every payload spilled is recorded `input.refused` `too-large`.

<a id="executor.blobs.absent"></a>
**executor.blobs.absent** · MUST · ts — Every read of a run notes the values its blob store did not hold; an open run whose state holds any of them (`heldAbsent`) is `refused`, `blobs-absent` ([exec.cycle.blobs-absent](../roles/executor.md#exec.cycle.blobs-absent)).

Why: The check is here and not in a node because the executor is the one role every node's runs pass through to be decided on.

<a id="executor.blobs.absent.message"></a>
**executor.blobs.absent.message** · MUST · ts — The `blobs-absent` message is `run <id> names values its blob store does not hold: seq 1 /trigger/payload sha256-…`, one entry per value ([exec.cycle.blobs-absent.message](../roles/executor.md#exec.cycle.blobs-absent.message)).

<a id="executor.blobs.absent.nothing-kept"></a>
**executor.blobs.absent.nothing-kept** · MUST · ts — Nothing is kept of a run refused `blobs-absent`, so the next `run` once the blobs are put drives it.

<a id="executor.bytes.absent"></a>
**executor.bytes.absent** · MUST · rows — Bytes a run does not hold fail the call `absent` ([blob.bytes.absent](../roles/adapter.md#blob.bytes.absent)), not retryable.

<a id="executor.bytes.kept"></a>
**executor.bytes.kept** · MUST · ts — The executor keeps whole small blobs it has read, at most 4 MiB each and 32 MiB in all, least recently used out first, keyed by run and name.

Why: An adapter that sends a run's media on every turn would read it every turn. A name is the hash of what the store holds, so a kept blob is never stale.

<a id="executor.bytes.streams"></a>
**executor.bytes.streams** · MUST · ts — A ranged read, or a blob larger than 4 MiB, streams from the store.

<a id="executor.inbox.batch"></a>
**executor.inbox.batch** · MUST · ts — The executor pulls at most 32 inputs at once.

<a id="executor.inbox.wait"></a>
**executor.inbox.wait** · MUST · ts — While calls are in flight the executor pulls with `waitMs` (30 s), and a settling call ends the wait; there is no polling interval.

Why: A cancel can interrupt the calls in flight.

<a id="executor.inbox.retry"></a>
**executor.inbox.retry** · MUST · ts — A waiting pull that fails is retried after 1 s, so calls in flight are still recorded.

<a id="executor.linger"></a>
**executor.linger** · MUST · ts — With `lingerMs`, a cycle that comes to rest keeps the run's lease and waits in `inbox.pull` for up to `lingerMs` before it releases.

<a id="executor.linger.default"></a>
**executor.linger.default** · MUST · ts — `lingerMs` is 0 unless given: release at once.

<a id="executor.linger.taken"></a>
**executor.linger.taken** · MUST · ts — An input sent while a run lingers (a person's next message) is taken at once, with no claim and no new acquire.

<a id="executor.linger.renewed"></a>
**executor.linger.renewed** · MUST · ts — While a run lingers each pull waits at most half the TTL, and the lease is renewed between them, so a long linger never lets the lease run out.

<a id="executor.linger.held"></a>
**executor.linger.held** · MUST · unchecked — A run that lingers is held: nobody else is offered it meanwhile, and the node never settles it ([run.unserved.settles](../roles/node.md#run.unserved.settles)).

<a id="executor.modules.refold"></a>
**executor.modules.refold** · MUST · ts — The executor folds a run with `moduleFold` ([module.fold](protocol.md#module.fold), [exec.resolve](../roles/executor.md#exec.resolve)) and refolds a kept state when the director's modules change.

<a id="executor.without.snapshots"></a>
**executor.without.snapshots** · MUST · unchecked — The executor has no snapshots or checkpoints: `checkpoint` events are markers for people, not for the executor, and its kept states are rebuilt from the log ([exec.keeps.rebuildable](../roles/executor.md#exec.keeps.rebuildable)).

<a id="executor.without.supervision"></a>
**executor.without.supervision** · MUST · unchecked — The executor has no supervision tree, drain, recycle or probe.

<a id="executor.without.supervision.drain"></a>
**executor.without.supervision.drain** · MAY · unchecked — A node that wants to drain stops calling `run` and lets leases expire.

<a id="executor.without.authorization"></a>
**executor.without.authorization** · MUST · unchecked — The executor has no tool authorization: the director issues `access.decide` and acts on the outcome; the executor just dispatches.

<a id="executor.without.conversation"></a>
**executor.without.conversation** · MUST · unchecked — The executor has no conversation logic: compaction is a `turn.compacted` decision the director appends after an `inference.complete` it issued for the summary.

<a id="executor.without.retries"></a>
**executor.without.retries** · MUST · unchecked — The executor has no retries and no timers: a director that wants a retry appends `timer.set` (and `step.attemptScheduled` for a step); the node fires it and it returns as `input.timer`.

<a id="executor.tests.own"></a>
**executor.tests.own** · MUST · unchecked — `tests/executor` holds what the reference adds: a single log read, pull retry, lease renewal, a thrown value with no string form, and fork, on the conformance suite's executor helpers.

<a id="executor.size"></a>
**executor.size** · MUST · unchecked — `@corbits-experimental/core-executor` is under 1,125 production lines (`bun run loc`).

Why: Past that, something that belongs in a director, an adapter or the protocol has crept in.
