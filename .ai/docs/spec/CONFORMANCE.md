# Conformance

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [The corpus](#the-corpus)
- [Running the rows without bun](#running-the-rows-without-bun)
- [The matching rule](#the-matching-rule)
- [A testee over stdio](#a-testee-over-stdio)
- [The runners](#the-runners)
- [Portable share](#portable-share)
- [Unchecked rules](#unchecked-rules)

## The corpus

Everything starts at `packages/protocol/src/conformance/manifest.json`. It names every data file, its family, the JSON Schemas each row (or the whole file) satisfies, and for a row file the `subject` it runs and its `matching`. A row is `{ id, name, rules, requires?, given, answer }`; a stepped row has `steps` in place of `answer`. `rules` cites rule ids, a case as `id#key`.

| family     | files | what it holds                                              |
| ---------- | ----- | ---------------------------------------------------------- |
| `pure`     | 78    | rows of a pure function, `subject`: any language runs them |
| `fixture`  | 2     | a fixture read whole                                       |
| `stepped`  | 54    | conversations: each step a call and what it answers        |
| `harness`  | 5     | rows that still name a world only a TypeScript test builds |
| `golden`   | 28    | a log read whole, with the views it folds to               |
| `states`   | 28    | a log read whole, with the run state it folds to           |
| `table`    | 2     | a table read whole                                         |
| `scenario` | 73    | an executor's run against a scripted world                 |
| `adapter`  | 17    |                                                            |

## Running the rows without bun

1. Read the manifest. Refuse a format or an `operators` version you do not know.
2. Validate every row of a file against each schema the manifest lists for it (`schemas/*.schema.json`, JSON Schema 2020-12); a row that fails is a broken corpus, never a pass.
3. For each row of a `pure` file, ask your implementation of the file's `subject` for its answer to `given`, and match it against `answer` by the matching rule below.
4. Write the report, one JSON line each: a header, one line per row (`row`, `rules`, `result` of `pass`, `fail` or `skipped`), then a summary (`schemas/report.schema.json`). A rule passes when a row citing it passed and none failed; a skipped row proves nothing.

## The matching rule

- A refusal matches by its code only, never by its message.
- An object matches key by key; under `exact` the answer holds no key the row does not, under `subset` it may.
- A plain list matches item by item; `$set` and `$subsequence` declare the other two orders.
- A one-key object whose key starts with `$` is an operator; `{ "$": name }` binds a symbolic value where first met and must equal it after.
- Time is never read: a row that needs a clock gives it in `given`.

## A testee over stdio

A runner may ask another process instead of linking an implementation: one JSON request a line on its stdin, one answer a line on its stdout, each carrying the request's `id`. `hello` answers `{ format, implementation, subjects }`; `call` with `subject` and `given` answers `{ answer }`, `{ refused: { code } }` or `{ unsupported }`. `bun packages/protocol/scripts/rows-testee.ts` is the reference's testee.

## The runners

- `bun run conformance:rows [--testee "<command>"]`: the reference runner, in process or against a testee.
- `bun run conformance:go`: a runner in Go with only its standard library (`conformance-go/`), run against the reference's testee and on its own Go subjects; it shows the corpus needs no TypeScript.

## Portable share

For each role, of its protocol `must` rules: how many a language-neutral check shows (a data row, a scenario, or the exported type that states it), how many TypeScript alone, and how many nothing.

Overall: portable share 63.1% (1342 of 2126 protocol must rules).

| role       | must rules | rows or types | ts  | unchecked | portable share |
| ---------- | ---------- | ------------- | --- | --------- | -------------- |
| access     | 21         | 17            | 3   | 1         | 81.0%          |
| adapter    | 89         | 44            | 23  | 22        | 49.4%          |
| every role | 560        | 378           | 105 | 77        | 67.5%          |
| blobs      | 33         | 22            | 6   | 5         | 66.7%          |
| client     | 12         | 1             | 10  | 1         | 8.3%           |
| crypto     | 12         | 7             | 3   | 2         | 58.3%          |
| director   | 28         | 13            | 5   | 10        | 46.4%          |
| executor   | 180        | 106           | 51  | 23        | 58.9%          |
| hub        | 244        | 146           | 66  | 32        | 59.8%          |
| inbox      | 24         | 22            | 0   | 2         | 91.7%          |
| inference  | 52         | 29            | 16  | 7         | 55.8%          |
| integrity  | 13         | 5             | 5   | 3         | 38.5%          |
| isolation  | 26         | 8             | 14  | 4         | 30.8%          |
| lease      | 28         | 25            | 1   | 2         | 89.3%          |
| log-store  | 48         | 36            | 6   | 6         | 75.0%          |
| messaging  | 20         | 14            | 6   | 0         | 70.0%          |
| node       | 357        | 212           | 124 | 21        | 59.4%          |
| operator   | 4          | 0             | 0   | 4         | 0.0%           |
| reader     | 35         | 14            | 12  | 9         | 40.0%          |
| runner     | 117        | 62            | 38  | 17        | 53.0%          |
| sdk        | 172        | 169           | 2   | 1         | 98.3%          |
| secrets    | 13         | 4             | 8   | 1         | 30.8%          |
| tools      | 38         | 8             | 27  | 3         | 21.1%          |

## Unchecked rules

Protocol `must` rules nothing checks. `bun run spec show <id>` says why.

- [adapter.no-opinion](roles/adapter.md#adapter.no-opinion)
- [adapter.convention.factory](roles/adapter.md#adapter.convention.factory)
- [adapter.convention.factory.returns](roles/adapter.md#adapter.convention.factory.returns)
- [adapter.convention.fetch](roles/adapter.md#adapter.convention.fetch)
- [adapter.convention.codes](roles/adapter.md#adapter.convention.codes)
- [adapter.convention.builders](roles/adapter.md#adapter.convention.builders)
- [adapter.convention.tool-codes](roles/adapter.md#adapter.convention.tool-codes)
- [adapter.log-store.rev.postgres](roles/log-store.md#adapter.log-store.rev.postgres)
- [adapter.lease.abandoned.reads](roles/lease.md#adapter.lease.abandoned.reads)
- [adapter.inbox.waiting.reads](roles/inbox.md#adapter.inbox.waiting.reads)
- [adapter.store.families](roles/adapter.md#adapter.store.families)
- [adapter.inference.media.executor-keeps](roles/executor.md#adapter.inference.media.executor-keeps)
- [adapter.inference.provider-call](roles/inference.md#adapter.inference.provider-call)
- [adapter.inference.scripted.summary](roles/inference.md#adapter.inference.scripted.summary)
- [adapter.inference.on-delta.open](roles/inference.md#adapter.inference.on-delta.open)
- [adapter.inference.on-delta.types](roles/inference.md#adapter.inference.on-delta.types)
- [adapter.inference.on-delta.not-replayed](roles/inference.md#adapter.inference.on-delta.not-replayed)
- [adapter.tools.tool.flat](roles/tools.md#adapter.tools.tool.flat)
- [adapter.tools.lsp.dispose](roles/tools.md#adapter.tools.lsp.dispose)
- [adapter.tools.kit-handlers](roles/tools.md#adapter.tools.kit-handlers)
- [adapter.access.allow-all.replaced](roles/node.md#adapter.access.allow-all.replaced)
- [adapter.secrets.from-store](roles/secrets.md#adapter.secrets.from-store)
- [adapter.isolation.inprocess.local-default](roles/isolation.md#adapter.isolation.inprocess.local-default)
- [adapter.isolation.subprocess.timeouts](roles/isolation.md#adapter.isolation.subprocess.timeouts)
- [adapter.isolation.docker.timeouts](roles/isolation.md#adapter.isolation.docker.timeouts)
- [adapter.sidecar.tools](roles/adapter.md#adapter.sidecar.tools)
- [adapter.blobs.sqlite.get-span](roles/blobs.md#adapter.blobs.sqlite.get-span)
- [adapter.blobs.postgres.table](roles/blobs.md#adapter.blobs.postgres.table)
- [adapter.blobs.postgres.lock](roles/blobs.md#adapter.blobs.postgres.lock)
- [adapter.blobs.delete.only-removal](roles/blobs.md#adapter.blobs.delete.only-removal)
- [adapter.blobs.outlives](roles/operator.md#adapter.blobs.outlives)
- [adapter.remote.failed-append](roles/executor.md#adapter.remote.failed-append)
- [hub.imports.protocol-only](roles/hub.md#hub.imports.protocol-only)
- [hub.state.projection](roles/hub.md#hub.state.projection)
- [hub.state.kept](roles/hub.md#hub.state.kept)
- [hub.state.cap](roles/hub.md#hub.state.cap)
- [hub.state.dropped](roles/hub.md#hub.state.dropped)
- [hub.state.no-database](roles/hub.md#hub.state.no-database)
- [hub.work.pull-only](roles/hub.md#hub.work.pull-only)
- [hub.claim.pages](roles/hub.md#hub.claim.pages)
- [hub.listen.loop](roles/hub.md#hub.listen.loop)
- [hub.listen.no-lost-change](roles/hub.md#hub.listen.no-lost-change)
- [hub.listen.no-tick](roles/hub.md#hub.listen.no-tick)
- [hub.directors.no-choosing](roles/hub.md#hub.directors.no-choosing)
- [hub.door.pull-wait-max](roles/hub.md#hub.door.pull-wait-max)
- [hub.blobs.sealed-as-stored](roles/hub.md#hub.blobs.sealed-as-stored)
- [hub.duties.reads](roles/hub.md#hub.duties.reads)
- [hub.duties.other-kinds](roles/hub.md#hub.duties.other-kinds)
- [hub.duties.claim-fails](roles/hub.md#hub.duties.claim-fails)
- [hub.sigs.door](roles/hub.md#hub.sigs.door)
- [hub.read.not-whole-log](roles/hub.md#hub.read.not-whole-log)
- [hub.bodies.protocol](roles/hub.md#hub.bodies.protocol)
- [hub.stream.wakes](roles/hub.md#hub.stream.wakes)
- [hub.auth.tokens.constant-time](roles/hub.md#hub.auth.tokens.constant-time)
- [hub.auth.blob.named](roles/hub.md#hub.auth.blob.named)
- [hub.auth.authenticate.reason-public](roles/operator.md#hub.auth.authenticate.reason-public)
- [hub.auth.no-sessions](roles/hub.md#hub.auth.no-sessions)
- [hub.auth.scope.claim](common/hub.md#hub.auth.scope.claim)
- [hub.shape.create](roles/hub.md#hub.shape.create)
- [hub.shape.options](roles/hub.md#hub.shape.options)
- [hub.shape.ports](roles/hub.md#hub.shape.ports)
- [hub.shape.authenticate](roles/hub.md#hub.shape.authenticate)
- [hub.shape.hub](roles/hub.md#hub.shape.hub)
- [hub.shape.ws.unread.default](roles/hub.md#hub.shape.ws.unread.default)
- [hub.workers.stopped](roles/executor.md#hub.workers.stopped)
- [failure.codes.owners](roles/adapter.md#failure.codes.owners)
- [fixture.event-whole](roles/runner.md#fixture.event-whole)
- [fixture.vector.judged](roles/runner.md#fixture.vector.judged)
- [fixture.vector.rule](roles/runner.md#fixture.vector.rule)
- [fixture.vector.files](roles/runner.md#fixture.vector.files)
- [fixture.parse.rule](roles/runner.md#fixture.parse.rule)
- [fixture.read.lines](roles/runner.md#fixture.read.lines)
- [hub.read.filled.http](roles/hub.md#hub.read.filled.http)
- [op.bytes.no-codec](roles/node.md#op.bytes.no-codec)
- [op.identity.first](roles/executor.md#op.identity.first)
- [op.operator.api](roles/node.md#op.operator.api)
- [port.ops.data-only](roles/adapter.md#port.ops.data-only)
- [port.failure.returned](roles/adapter.md#port.failure.returned)
- [port.signal.none](roles/adapter.md#port.signal.none)
- [port.names.closed](common/port.md#port.names.closed)
- [port.log.interface](roles/log-store.md#port.log.interface)
- [port.lease.interface](roles/lease.md#port.lease.interface)
- [port.inbox.interface](roles/inbox.md#port.inbox.interface)
- [port.ops.signature](roles/adapter.md#port.ops.signature)
- [port.ops.output.bytes-put](roles/executor.md#port.ops.output.bytes-put)
- [port.inference.finished-turn](roles/inference.md#port.inference.finished-turn)
- [port.ops.recorded-same](roles/adapter.md#port.ops.recorded-same)
- [port.ops.hydrate.same](roles/adapter.md#port.ops.hydrate.same)
- [port.inference.served](roles/inference.md#port.inference.served)
- [port.access.words](roles/access.md#port.access.words)
- [port.isolation.start.aborted](roles/isolation.md#port.isolation.start.aborted)
- [port.crypto.interface](roles/crypto.md#port.crypto.interface)
- [port.crypto.types-only](roles/crypto.md#port.crypto.types-only)
- [port.integrity.not-a-port](roles/integrity.md#port.integrity.not-a-port)
- [port.integrity.sha256.exports](roles/integrity.md#port.integrity.sha256.exports)
- [port.integrity.cases](roles/integrity.md#port.integrity.cases)
- [port.module.served](roles/executor.md#port.module.served)
- [port.module.key.provider](roles/adapter.md#port.module.key.provider)
- [port.module.adapter.typed](roles/sdk.md#port.module.adapter.typed)
- [port.module.checked-ports](roles/adapter.md#port.module.checked-ports)
- [port.module.checked-ports.refused](roles/adapter.md#port.module.checked-ports.refused)
- [port.module.no-duty](roles/node.md#port.module.no-duty)
- [port.module.cases](roles/adapter.md#port.module.cases)
- [port.blobs.interface](roles/blobs.md#port.blobs.interface)
- [port.blobs.get.trusted](roles/reader.md#port.blobs.get.trusted)
- [port.log.append](roles/log-store.md#port.log.append)
- [scenario.no-wall-time](roles/runner.md#scenario.no-wall-time)
- [scenario.listed](roles/runner.md#scenario.listed)
- [scenario.fields](roles/runner.md#scenario.fields)
- [scenario.decision.patterns](roles/runner.md#scenario.decision.patterns)
- [scenario.decision.commands](roles/runner.md#scenario.decision.commands)
- [scenario.lease.at-once](roles/runner.md#scenario.lease.at-once)
- [scenario.step.await.bounded](roles/runner.md#scenario.step.await.bounded)
- [scenario.rest.store-calls](roles/runner.md#scenario.rest.store-calls)
- [scenario.rest.waiting](roles/runner.md#scenario.rest.waiting)
- [scenario.compare.fixed-messages](roles/runner.md#scenario.compare.fixed-messages)
- [sidecar.spec.env-no-material](roles/executor.md#sidecar.spec.env-no-material)
- [sidecar.key](common/sidecar.md#sidecar.key)
- [sidecar.material.only-tools](common/sidecar.md#sidecar.material.only-tools)
- [sidecar.log.no-material](common/sidecar.md#sidecar.log.no-material)
- [value.too-large.append.http](roles/hub.md#value.too-large.append.http)
- [wire.codec.suite](common/wire.md#wire.codec.suite)
- [wire.transport.remote-ports](roles/executor.md#wire.transport.remote-ports)
- [wire.http.operator-client](roles/client.md#wire.http.operator-client)
- [wire.tls.version](common/wire.md#wire.tls.version)
- [wire.token.charset](common/wire.md#wire.token.charset)
- [wire.token.entropy](common/wire.md#wire.token.entropy)
- [blob.bytes.never-in-event](common/blob.md#blob.bytes.never-in-event)
- [blob.bytes.director-descriptors](roles/director.md#blob.bytes.director-descriptors)
- [child.end.cause](roles/director.md#child.end.cause)
- [child.serve.executor-options](roles/executor.md#child.serve.executor-options)
- [child.message.sent](common/child.md#child.message.sent)
- [child.message.legal](common/child.md#child.message.legal)
- [child.message.pushed](roles/node.md#child.message.pushed)
- [child.message.only](common/child.md#child.message.only)
- [command.issue.typed](common/command.md#command.issue.typed)
- [command.issue.input](common/command.md#command.issue.input)
- [conformance.transition.table-generated](roles/runner.md#conformance.transition.table-generated)
- [convention.unchecked](common/convention.md#convention.unchecked)
- [convention.valid-log](common/convention.md#convention.valid-log)
- [convention.no-bump](common/convention.md#convention.no-bump)
- [conversation.compacted.stays](common/conversation.md#conversation.compacted.stays)
- [director-change.attributed](common/director-change.md#director-change.attributed)
- [director.cause.module.switch](roles/director.md#director.cause.module.switch)
- [director.cause.no-recovered](roles/director.md#director.cause.no-recovered)
- [director.decide.pure](roles/director.md#director.decide.pure)
- [director.decide.no-ports](roles/director.md#director.decide.no-ports)
- [director.tools.lists](roles/director.md#director.tools.lists)
- [director.tools.definitions-read](roles/director.md#director.tools.definitions-read)
- [director.holds](roles/director.md#director.holds)
- [director.unheld.served](roles/node.md#director.unheld.served)
- [erase.reader](roles/reader.md#erase.reader)
- [erase.no-event-delete](common/erase.md#erase.no-event-delete)
- [erase.unnamed.refused-input](roles/node.md#erase.unnamed.refused-input)
- [erase.unnamed.node-none](roles/node.md#erase.unnamed.node-none)
- [event.envelope.schema](common/event.md#event.envelope.schema)
- [event.number.string](common/event.md#event.number.string)
- [exec.factory](roles/node.md#exec.factory)
- [exec.cycle.absent.unheld](roles/executor.md#exec.cycle.absent.unheld)
- [exec.resolve](roles/executor.md#exec.resolve)
- [exec.append.valid](roles/executor.md#exec.append.valid)
- [exec.order.call-open](roles/executor.md#exec.order.call-open)
- [exec.order.bytes-first](roles/executor.md#exec.order.bytes-first)
- [exec.order.abort-after-end](roles/executor.md#exec.order.abort-after-end)
- [exec.order.after-loss](roles/executor.md#exec.order.after-loss)
- [exec.order.release-last](roles/executor.md#exec.order.release-last)
- [exec.order.no-acquire](roles/executor.md#exec.order.no-acquire)
- [format.protocol-version.semver](common/format.md#format.protocol-version.semver)
- [format.protocol-version.names](common/format.md#format.protocol-version.names)
- [format.protocol-version.bumps](common/format.md#format.protocol-version.bumps)
- [format.protocol-version.not-logged](common/format.md#format.protocol-version.not-logged)
- [format.names](common/format.md#format.names)
- [format.v.fork](roles/node.md#format.v.fork)
- [format.v.store](roles/log-store.md#format.v.store)
- [format.open.own-data](common/format.md#format.open.own-data)
- [format.carried](common/format.md#format.carried)
- [format.changes](common/format.md#format.changes)
- [format.cumulative](roles/reader.md#format.cumulative)
- [format.v.never-decreases](common/format.md#format.v.never-decreases)
- [format.module-changes-none](common/format.md#format.module-changes-none)
- [format.upgrade-order](roles/operator.md#format.upgrade-order)
- [format.negotiated](common/format.md#format.negotiated)
- [format.frozen](common/format.md#format.frozen)
- [format.unfrozen](common/format.md#format.unfrozen)
- [gate.opened](roles/director.md#gate.opened)
- [gate.request](common/gate.md#gate.request)
- [gate.answered-by](common/gate.md#gate.answered-by)
- [id.unique.minter](common/id.md#id.unique.minter)
- [id.types](common/id.md#id.types)
- [id.type.string](common/id.md#id.type.string)
- [input.message.no-kinds](common/input.md#input.message.no-kinds)
- [input.message.typed](roles/node.md#input.message.typed)
- [input.message.from-claimed](common/input.md#input.message.from-claimed)
- [input.push.too-large](roles/node.md#input.push.too-large)
- [input.push.sigs-too-large](roles/node.md#input.push.sigs-too-large)
- [integrity.scheme.interface](common/integrity.md#integrity.scheme.interface)
- [integrity.proof.says](common/integrity.md#integrity.proof.says)
- [integrity.proof.says-not](common/integrity.md#integrity.proof.says-not)
- [integrity.key.one](roles/node.md#integrity.key.one)
- [integrity.key.write-credentials](roles/operator.md#integrity.key.write-credentials)
- [integrity.door.adapters](roles/adapter.md#integrity.door.adapters)
- [integrity.limits.head](roles/reader.md#integrity.limits.head)
- [intent.port-ops](common/intent.md#intent.port-ops)
- [intent.port-names](common/intent.md#intent.port-names)
- [kind.schema.defs](common/kind.md#kind.schema.defs)
- [log.append.only](common/log.md#log.append.only)
- [log.append.run-id-kept](roles/node.md#log.append.run-id-kept)
- [log.append.lease.no-port](roles/log-store.md#log.append.lease.no-port)
- [log.append.verdict.state](common/log.md#log.append.verdict.state)
- [log.append.no-secrets](common/log.md#log.append.no-secrets)
- [log.append.no-secrets.adapters](roles/adapter.md#log.append.no-secrets.adapters)
- [log.read.no-lease](roles/log-store.md#log.read.no-lease)
- [log.read.follow.no-chain](roles/node.md#log.read.follow.no-chain)
- [module-version.change](common/module-version.md#module-version.change)
- [module-version.reads.not-recorded](common/module-version.md#module-version.reads.not-recorded)
- [module.kind.kernel-no-colon](common/module.md#module.kind.kernel-no-colon)
- [module.checked.command](roles/executor.md#module.checked.command)
- [module.checked.output](roles/executor.md#module.checked.output)
- [module.state.absent-value](common/module.md#module.state.absent-value)
- [module.fold](common/module.md#module.fold)
- [module.ports.no-compile](roles/node.md#module.ports.no-compile)
- [name.pattern.granted-only](common/name.md#name.pattern.granted-only)
- [name.refusal.message-own](common/name.md#name.refusal.message-own)
- [name.refusal.message-no-secret](common/name.md#name.refusal.message-no-secret)
- [party.same-party](common/party.md#party.same-party)
- [party.name-shown](roles/reader.md#party.name-shown)
- [party.labels.reserved](common/party.md#party.labels.reserved)
- [party.no-statement](common/party.md#party.no-statement)
- [party.reader.one-request](roles/reader.md#party.reader.one-request)
- [party.limits.until](roles/node.md#party.limits.until)
- [party.limits.retired-rows](roles/reader.md#party.limits.retired-rows)
- [payload.slot](common/payload.md#payload.slot)
- [payload.kernel-unread](common/payload.md#payload.kernel-unread)
- [proto.exports.described](common/proto.md#proto.exports.described)
- [proto.log.append-only](common/proto.md#proto.log.append-only)
- [proto.views.projections](common/proto.md#proto.views.projections)
- [proto.ports.swappable](common/proto.md#proto.ports.swappable)
- [proto.ports.change](common/proto.md#proto.ports.change)
- [reader.read](roles/reader.md#reader.read)
- [readers.report.presence-advice](roles/node.md#readers.report.presence-advice)
- [run.principal.decides-nothing](common/run.md#run.principal.decides-nothing)
- [run.pool.decides-nothing](common/run.md#run.pool.decides-nothing)
- [run.unserved.wait](roles/node.md#run.unserved.wait)
- [run.unserved.code.fork](roles/node.md#run.unserved.code.fork)
- [run.sigs.statement](common/run.md#run.sigs.statement)
- [run.sigs.reader](roles/reader.md#run.sigs.reader)
- [run.sigs.unread](common/run.md#run.sigs.unread)
- [value.ref.new-scheme](common/value.md#value.ref.new-scheme)
- [value.ref.writer](roles/executor.md#value.ref.writer)
- [value.too-large.intent](roles/executor.md#value.too-large.intent)
- [value.too-large.command](roles/executor.md#value.too-large.command)
- [view.kinds.table](common/view.md#view.kinds.table)
- [abi.fuel.fixed](common/abi.md#abi.fuel.fixed)
