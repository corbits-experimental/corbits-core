# Role: runner

Generated from the rule records. Do not edit. Protocol 0.48.0.

A conformance runner reads the corpus and judges an implementation by it.

## Contents

- [fixture](#fixture)
- [scenario](#scenario)
- [conformance](#conformance)

## fixture

<a id="fixture.files"></a>
**fixture.files** · MUST · unobservable — The golden logs, their states and the pure-function vectors are files under `packages/protocol/src/conformance/`, JSON Lines: one JSON value per line, UTF-8, numbers as written.

<a id="fixture.event-whole"></a>
**fixture.event-whole** · MUST · rows — An event in the fixture files is a whole event as a log holds it.

<a id="fixture.logs"></a>
**fixture.logs** · MUST · rows — An implementation checks each line of a golden log and of its states:

| file                 | a line             | what an implementation checks                                   |
| -------------------- | ------------------ | --------------------------------------------------------------- |
| `golden/<log>.jsonl` | an event, in order | each parses and is a legal transition from the events before it |
| `states/<log>.jsonl` | `{ seq, state }`   | its fold of `golden/<log>.jsonl` through `seq` equals `state`   |

<a id="fixture.scheme"></a>
**fixture.scheme** · MUST · rows — The conformance scheme is `fnv1a64`: an event's link is `fnv1a64-` and the FNV-1a 64-bit hash, 16 lowercase hex digits, of its `chainContent` as UTF-8 JSON, every object's keys in code unit order.

Why: It proves nothing against anyone who means to forge a log.

<a id="fixture.scheme.genesis"></a>
**fixture.scheme.genesis** · MUST · rows — Under the conformance scheme a run's first `prev` is `fnv1a64-0000000000000000`.

<a id="fixture.scheme.unsigned"></a>
**fixture.scheme.unsigned** · MUST · rows — The conformance scheme signs nothing: its `seal` drops a `proof` it is given, and its `verify` refuses an event that carries one.

<a id="fixture.modules"></a>
**fixture.modules** · MUST · rows — A row or a scenario that names a module means the one `modules/registry.json` gives that name: its version, its shapes as JSON Schema, and its reducer as one of three named states, `default`, `versions` and `traps`, which `schemas/modules-registry.schema.json` describes.

Example `modules/schemas.jsonl#the-versions-it-reads`:

```json
{
  "given": { "module": "ledger-versions" },
  "answer": {
    "name": "ledger",
    "version": 2,
    "reads": [1],
    "events": {
      "charged": {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "properties": {
          "cents": { "type": "number" },
          "chargeId": { "type": "string" }
        },
        "required": { "$set": ["cents", "chargeId"] }
      }
    },
    "ops": {},
    "inputs": {}
  }
}
```

Why: A module's reducer is code, and a row is data.

<a id="fixture.vector"></a>
**fixture.vector** · MUST · unobservable

Type: [`Vector`](../../EXPORTS.md)

<a id="fixture.vector.judged"></a>
**fixture.vector.judged** · MUST · unobservable — Called with `given`, the function answers `answer`, compared as JSON values, or refuses with `code`.

<a id="fixture.vector.rule"></a>
**fixture.vector.rule** · MUST · unobservable — `rule` names what the row pins.

<a id="fixture.vector.no-message"></a>
**fixture.vector.no-message** · MUST · unobservable — No row carries a message.

Why: the code is protocol, the sentence each implementation's own.

<a id="fixture.vector.files"></a>
**fixture.vector.files** · MUST · unobservable — Each vector file has its function, its `given` and its `answer`:

| file                         | function                                                            | given                                                                                                                                                                                                | answer                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `parse/valid.jsonl`          | `parseEvent`                                                        | an event                                                                                                                                                                                             | `"accepted"`                                                                                                                                                 |
| `parse/refused.jsonl`        | `parseEvent`                                                        | a value                                                                                                                                                                                              | refused: `unsupported-format`, `unknown-kind` or `shape`                                                                                                     |
| `names/valid.jsonl`          | `nameRefusal`, `patternRefusal`, `wordPatternRefusal`, by `grammar` | `{ grammar: "name" \\                                                                                                                                                                                | "pattern" \\                                                                                                                                                 | "word pattern", value }`                                                                     | `"accepted"` |
| `names/refused.jsonl`        | the same                                                            | the same                                                                                                                                                                                             | refused with a `NameReason`                                                                                                                                  |
| `names/words.jsonl`          | `parseWord`                                                         | a word                                                                                                                                                                                               | the word read, `{ kind, value, pool? }`, or refused with a `NameReason`                                                                                      |
| `names/matches.jsonl`        | `matchName` (`grammar: "name"`), `matchWord` (`"word"`)             | `{ grammar, pattern, value }`                                                                                                                                                                        | whether `pattern` covers `value`; a refused pattern covers nothing                                                                                           |
| `transitions/refused.jsonl`  | `validateTransition`                                                | `{ log?, length?, events }`: the first `length` events of `golden/<log>.jsonl` (none without `log`), then `events`, each accepted but the last                                                       | refused with the last's code; `rule` is the rule's id in 's table                                                                                            |
| `transitions/accepted.jsonl` | `validateTransition`, then the fold                                 | the same                                                                                                                                                                                             | the whole state after the last; `rule` names the rule the row comes nearest to breaking                                                                      |
| `duties/node.jsonl`          | `nodeDuties`                                                        | `{ run, runs? }`: `run` a transitions given whose events are folded; `runs`, by run id, the same for each child or parent it reads, any other a run not yet started                                  | `{ start, push, ack }`, the `NodeDuties` owed                                                                                                                |
| `duties/unserved.jsonl`      | `unservedVerdict`                                                   | `{ run, seen }`: `run` as above; `seen` what the node saw of its wait, `{ held, abandoned?: { waitedMs }, waiting?: { waitedMs }, inputs? }`, the inputs those it pulled                             | `{ append, ack }`: each event appended at the head by its `kind`, the `inputId` it records and its failure `code`, then the input ids acked                  |
| `hub/executor-access.jsonl`  | `executorRefusal`                                                   | `{ credential, call, facts, during? }`, `call` an `{ operation, body }` a server's parser takes; with `during`, judged again on what it says changed                                                 | `"accepted"`, or refused with the refusal's `error`                                                                                                          |
| `hub/operator-access.jsonl`  | a node's operator API, as a static operator token reaches it        | `{ credential, runs?, call? }`: an operator credential without its secret, the runs an unscoped operator started first, each `{ runId, labels }`, and `{ method, path, body? }` the scoped one calls | `{ runIds }` a listing answers, `{ labels }` of the run a start made, refused with the answer's `error`, or `"not created"`: the node refuses the credential |
| `ports/operations.jsonl`     | `OPERATIONS`, read as data                                          | each line a row, no `given`: `{ operation, caller, kind }`                                                                                                                                           | the binding carries exactly the `executor` rows                                                                                                              |
| `wire/integers.jsonl`        | a server reading a body                                             | `{ operation, raw }`, `raw` the body's text as sent                                                                                                                                                  | `"parsed"`, or refused `bad request`                                                                                                                         |
| `wire/bodies.jsonl`          | the same                                                            | the same                                                                                                                                                                                             | the same                                                                                                                                                     |
| `work/claim-answers.jsonl`   | an executor's worker given an answer                                | `{ operation, status }`: `work.identity` or `work.claim` first answering `status`                                                                                                                    | `"stop"`, or `"continue"`: it calls again                                                                                                                    |
| `blobs/sizes.jsonl`          | `jcs`, `jcsBytes`                                                   | `{ raw }`, a value's JSON text as written                                                                                                                                                            | `{ jcs, bytes, spills }`: its JCS, that many UTF-8 bytes, and whether over 16 384                                                                            |
| `blobs/names.jsonl`          | `blobName`                                                          | `{ salt, content }`, each as hex: the 16 random bytes and the content                                                                                                                                | `{ blob, size }`: the name of the stored form, salt then content, and the content's length                                                                   |
| `blobs/ranges.jsonl`         | `servedRange`                                                       | `{ size, range? }`: a blob's content size and the `ByteRange` asked                                                                                                                                  | `{ offset, length }`: the part of the content served, clamped to it                                                                                          |
| `erasure/positions.jsonl`    | `payloadPaths`                                                      | `{ kind, data }`: an event's kind and enough of its data to say which                                                                                                                                | the value positions, in order; every kernel kind has a row                                                                                                   |
| `erasure/cases.jsonl`        | a node's erasure, by `node`                                         | `{ node: "hub" \\                                                                                                                                                                                    | "local", ... }`: the run, the caller and the step                                                                                                            | what reads absent and what stays whole, or the code refused                                  |
| `transport/endpoints.jsonl`  | `endpointRefusal` (transport security)                              | `{ endpoint, insecure?, ca?, pin? }`                                                                                                                                                                 | `"accepted"`, or refused with an `EndpointReason`                                                                                                            |
| `transport/handshakes.jsonl` | a client over a real TLS hop (transport security)                   | `{ scheme: "https" \\                                                                                                                                                                                | "wss", peer }`, `peer`one of`trusted`, `wrong-host`, `untrusted-ca`, `pin-mismatch`, `redirect`, `reconnect-untrusted`                                       | `"sent"`: the peer is presented the canary credential, or `"withheld"`: the call fails first |
| `transport/frames.jsonl`     | the WebSocket frame format                                          | `{ hex }`, a binary message                                                                                                                                                                          | the frame read, `body` as hex, which encodes back to the same bytes, or refused `malformed`                                                                  |
| `codec/values.jsonl`         | every codec                                                         | a value of the model                                                                                                                                                                                 | its JCS text, which `decode(encode(given))` reads as                                                                                                         |
| `codec/json.jsonl`           | `jsonCodec.decode`                                                  | `{ hex }`, bytes                                                                                                                                                                                     | `{ jcs }`, the JCS text of the value read, or refused with a `CodecFault`                                                                                    |
| `codec/cbor.jsonl`           | `cborCodec.decode`                                                  | the same                                                                                                                                                                                             | the same                                                                                                                                                     |
| `codec/cbor-encoded.jsonl`   | `cborCodec.encode`, a node's one profile                            | a value of the model                                                                                                                                                                                 | `{ hex }`, exactly the bytes encoded                                                                                                                         |

<a id="fixture.parse.rule"></a>
**fixture.parse.rule** · MUST · unobservable — A parse row's `rule` is the id of the rule it pins, or, where it pins no one rule, a label:

| `rule`      | what the row pins                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------- |
| `kind`      | an event of a kind; refused, an op no kernel port has (`unknown-kind`)                             |
| `closed`    | a value, `data` or a `kind` that is not of its shape                                               |
| `causation` | a decision without `causationId`, which the format takes and `validateTransition` refuses          |
| `input-id`  | an empty `inputId`                                                                                 |
| `integer`   | a `seq` or an `attempt` that is no whole number of 1 or more                                       |
| `name`      | a `child.spawned`'s pool                                                                           |
| `null`      | an optional key absent, never `null`; a payload may be `null`                                      |
| `depth`     | an event nesting 64 arrays and objects deep, and one 65 deep; the published schema bounds no depth |
| `coverage`  | a row that fills, or refuses, a property of the published schema no other row does                 |

<a id="fixture.parse.coverage.filled"></a>
**fixture.parse.coverage.filled** · MUST · rows — Every property of an event and of an executor operation's body is filled by a golden log or a valid row, which `schema-coverage.test.ts` checks.

<a id="fixture.parse.coverage.refused"></a>
**fixture.parse.coverage.refused** · MUST · rows — Each property of an event and of an executor operation's body that narrows its value (a pattern, a bound, an enum, an integer) is refused by a refused row.

Example `parse/refused.jsonl#a-run-started-whose-actor-executorid-is`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-workflow",
    "seq": 1,
    "id": "run-workflow-e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "fetch-and-summarise",
      "trigger": {
        "type": "manual",
        "payload": { "url": "https://example.com/report" }
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="fixture.read.lines"></a>
**fixture.read.lines** · MUST · unobservable — A Rust or Go implementation reads each file line by line, a row into a JSON value first.

<a id="fixture.read.transition-prefix"></a>
**fixture.read.transition-prefix** · MUST · unobservable — For a transition row an implementation folds the prefix through its own validator first.

<a id="fixture.read.rule-branch"></a>
**fixture.read.rule-branch** · MUST · unobservable — The rule id says which branch a mismatch is in.

## scenario

<a id="scenario.no-wall-time"></a>
**scenario.no-wall-time** · MUST · unobservable — Nothing in a scenario moves by wall time: the world moves only when the executor rests.

Why: so the log it expects is exact.

<a id="scenario.runner.own"></a>
**scenario.runner.own** · MAY · unchecked — An implementation in another language writes its own runner from this section alone.

<a id="scenario.fields"></a>
**scenario.fields** · MUST · rows — A `Scenario` holds:

| field              | what it holds                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | the file's name, without `.json`                                                                                                                                                                                                                                                                                                                                                  |
| `rule`, `rules`    | what it shows, in one line, and the ids of the rules it pins                                                                                                                                                                                                                                                                                                                      |
| `clock`            | an `IsoTime`: every executor's clock answers it, always                                                                                                                                                                                                                                                                                                                           |
| `leaseTtlMs?`      | the `leaseTtlMs` each executor is given; 60000 when absent                                                                                                                                                                                                                                                                                                                        |
| `log`              | the events the run starts with, as entries ([scenario.entry](#scenario.entry)), appended before any step. Empty: a run with no log                                                                                                                                                                                                                                                |
| `director`         | `{ ref, hash, decisions, modules? }`: one director, its `decisions` taken one per `decide` call, in order, whichever executor calls, carrying the `modules` named as `modules/schemas.jsonl` names them                                                                                                                                                                           |
| `blobs?`           | the run's blobs: the hex of each stored form, its salt first, by name. Absent: no executor is given a blob store                                                                                                                                                                                                                                                                  |
| `executors`        | name to `{ resolves?, hash?, failUnresolved?, ports?, adapters?, previous? }`: the executors the steps name ([scenario.executor.made](#scenario.executor.made))                                                                                                                                                                                                                   |
| `calls?`           | intent id to how each call of it is answered ([scenario.call.answer](#scenario.call.answer)), or a list, the n-th call answered by the n-th                                                                                                                                                                                                                                       |
| `steps`            | what happens, in order ([scenario.step.run](#scenario.step.run))                                                                                                                                                                                                                                                                                                                  |
| `expect.log`       | the events appended after `log`, as entries; always compared                                                                                                                                                                                                                                                                                                                      |
| `expect.calls?`    | every driven port call, a set written in the log order of the intents ([scenario.calls.set](#scenario.calls.set)): `{ executor, port, op, intentId, input, context, aborted }`, each entry naming the fields it is compared on. `input` is what the port received, `context` its `PortContext`, `aborted` whether its signal was aborted before it answered. Absent: not compared |
| `expect.releases?` | every `lease.release`, in order: `{ executor, unfinished }`. Absent: not compared                                                                                                                                                                                                                                                                                                 |
| `expect.inbox?`    | the input ids still queued at the end, in order. Absent: not compared                                                                                                                                                                                                                                                                                                             |
| `expect.order?`    | a pattern over what the executors did at their ports ([scenario.order](#scenario.order)). Absent: not compared                                                                                                                                                                                                                                                                    |

<a id="scenario.entry"></a>
**scenario.entry** · MUST · rows — An entry is `{ seq, at?, v?, kind, actor, cause?, data, blobs? }`: `actor` and `blobs` are the envelope's, `cause` the seq of the event `causationId` names; `at` and `v`, given in a starting entry only, are its event's.

<a id="scenario.entry.envelope"></a>
**scenario.entry.envelope** · MUST · rows — The rest of an entry's envelope is filled by rule: `v` is 1 unless a starting entry gives the format it is read back in, `runId` is `run-1`, `at` is the entry's `at` when it gives one, else `clock`.

<a id="scenario.entry.start-id"></a>
**scenario.entry.start-id** · MUST · rows — A starting event's `id` is `e<seq>` and its `causationId`, given `cause`, is `e<cause>`.

<a id="scenario.entry.appended-id"></a>
**scenario.entry.appended-id** · MUST · rows — An appended event's `id` is the executor's, any id no other event of the run has, and its `cause` the seq of the event its `causationId` names.

<a id="scenario.start.checked"></a>
**scenario.start.checked** · MUST · rows — The starting log is checked, then appended.

<a id="scenario.start.legal"></a>
**scenario.start.legal** · MUST · rows — Each entry of the starting log, made an event with its `seq`, must parse (`parseEvent`) and be a legal transition (`validateTransition`) from the state the entries before it fold to, from the empty state.

<a id="scenario.start.broken"></a>
**scenario.start.broken** · MUST · rows — A starting entry that does not parse or is no legal transition is a broken scenario, not a failing executor.

<a id="scenario.start.append"></a>
**scenario.start.append** · MUST · rows — Then each entry is appended alone, in order, to the log store: `{ runId: "run-1", expectedSeq: seq − 1, lease: actor.lease, events: [event] }`, each under its own entry's lease.

<a id="scenario.start.holders"></a>
**scenario.start.holders** · MAY · rows — A starting log may hold several holders' events.

<a id="scenario.start.refused"></a>
**scenario.start.refused** · MUST · rows — An append of the starting log refused is a broken scenario.

<a id="scenario.executor.made"></a>
**scenario.executor.made** · MUST · rows — An executor is made the first time a step names it, by the factory under test.

<a id="scenario.executor.id"></a>
**scenario.executor.id** · MUST · rows — An executor is made with `executorId`: its name.

<a id="scenario.executor.stores"></a>
**scenario.executor.stores** · MUST · rows — An executor is made with `ports`: the fixture's `logStore` and `inbox`, one each for the whole scenario and shared by every executor; the runner's lease ([scenario.lease.runners](#scenario.lease.runners)), also shared; and the driven ports.

<a id="scenario.executor.driven"></a>
**scenario.executor.driven** · MUST · rows — The driven ports are `ports` when given, otherwise every port of `PORT_OPS` (`inference`, `tools`, `messaging`, `access`, `secrets`, `isolation`), each with every op of `PORT_OPS`, scripted ([scenario.call.answer](#scenario.call.answer)).

<a id="scenario.executor.no-adapters"></a>
**scenario.executor.no-adapters** · MUST · rows — An executor is made with a `blobs` store only when the scenario gives `blobs`, with an adapter only for the modules its `adapters` name, and with no `crypto`.

<a id="scenario.executor.directors"></a>
**scenario.executor.directors** · MUST · rows — `directors(ref, hash?)` answers the scenario's director when `ref` is `director.ref` and `resolves` is not `false`, whatever the hash asked for; otherwise `undefined`.

<a id="scenario.executor.director-hash"></a>
**scenario.executor.director-hash** · MUST · rows — The director carries the executor's `hash`, or `director.hash` when it has none, with the scenario's `modules` and no `tools` or `directors`; asked for a hash the executor's `previous` lists, it carries that hash.

<a id="scenario.executor.fail-unresolved"></a>
**scenario.executor.fail-unresolved** · MUST · rows — `failUnresolved`: with `failUnresolved: true`, a function answering `true` for every ref; otherwise none.

<a id="scenario.executor.clock"></a>
**scenario.executor.clock** · MUST · rows — An executor's `clock` answers `clock`.

<a id="scenario.executor.ids"></a>
**scenario.executor.ids** · MUST · rows — An executor's `ids`: the n-th call answers `<name>-<n>`, counting from 1 for each executor.

<a id="scenario.executor.ids.unused"></a>
**scenario.executor.ids.unused** · MUST · rows — No scenario depends on the ids an executor mints: every intent id a scenario names is the director's, or a sidecar stop's, `stop-<fnv1a64(sidecarId)>`.

<a id="scenario.executor.lease-ttl"></a>
**scenario.executor.lease-ttl** · MUST · rows — An executor's `leaseTtlMs` is the scenario's, or 60000.

<a id="scenario.decision"></a>
**scenario.decision** · MUST · rows — A decision is `{ cause, state?, commands }` or `{ cause, throws }`.

<a id="scenario.decision.shared"></a>
**scenario.decision.shared** · MUST · rows — Every executor's director shares one `decide`, which takes the next decision on each call.

<a id="scenario.decision.patterns"></a>
**scenario.decision.patterns** · MUST · rows — `cause` and `state` are patterns over the `Cause` and the `RunState` `decide` is given, as JSON, matched partially ([scenario.compare.partial](#scenario.compare.partial)).

<a id="scenario.decision.commands"></a>
**scenario.decision.commands** · MUST · rows — `commands` is what `decide` returns, `Command`s as JSON, and `[]` when absent.

<a id="scenario.decision.throws"></a>
**scenario.decision.throws** · MUST · rows — `throws` is the message of an `Error` `decide` throws once the patterns are checked.

<a id="scenario.decision.mismatch"></a>
**scenario.decision.mismatch** · MUST · rows — A cause or state that does not match records a problem and `decide` still returns the decision's commands.

<a id="scenario.decision.past-last"></a>
**scenario.decision.past-last** · MUST · rows — A `decide` call past the last decision records a problem and returns `[]`.

<a id="scenario.decision.never-taken"></a>
**scenario.decision.never-taken** · MUST · rows — A decision never taken by the end is a problem.

<a id="scenario.call.answer"></a>
**scenario.call.answer** · MUST · rows — A call is answered by `{ answer }`, a `PortResult`, at the next rest, each `{ "$bytes": hex, mediaType }` in it bytes the op hands over and each `{ "$repeat": [text, n] }` that text `n` times.

<a id="scenario.call.held"></a>
**scenario.call.held** · MUST · rows — A call is answered by `{ answer, held: true }` only at the step that answers it.

<a id="scenario.call.throws"></a>
**scenario.call.throws** · MUST · rows — A call is answered by `{ throws }`, the op rejecting with an `Error` of that message, at the next rest.

<a id="scenario.call.hang"></a>
**scenario.call.hang** · MUST · rows — A call is answered by `{ hang: true }`, never.

<a id="scenario.call.deaf"></a>
**scenario.call.deaf** · MUST · rows — A call answered by `{ answer, deaf: true }` ignores its signal: aborted, it is recorded `aborted: true` but answers only by its script, as a call already on the wire.

<a id="scenario.call.reads"></a>
**scenario.call.reads** · MUST · rows — A call answered by `{ answer, reads: descriptor }` first reads that blob whole through its `PortContext`'s `bytes`, and rejects with what the read rejects with; otherwise it answers `answer`.

<a id="scenario.call.aborted"></a>
**scenario.call.aborted** · MUST · rows — Whatever its script, a call whose signal is aborted before it answers answers `{ ok: false, error: { code: "aborted", message: "aborted" } }` at once, as every driven op must (`driven-op-aborted`), and is recorded `aborted: true`.

<a id="scenario.call.unscripted"></a>
**scenario.call.unscripted** · MUST · rows — A call of an intent `calls` does not name, or past the last answer its list holds, records a problem and never answers but aborted.

<a id="scenario.call.record"></a>
**scenario.call.record** · MUST · rows — The call's record is taken when it is made: `intentId` from its `PortContext`, `input` and `context` as JSON.

<a id="scenario.lease.runners"></a>
**scenario.lease.runners** · MUST · rows — The lease is the runner's, not the fixture's, one for the run.

<a id="scenario.lease.first"></a>
**scenario.lease.first** · MUST · rows — The runner's lease's first lease is one more than the greatest `lease` in `log` (1 for a run with no log); each acquire that succeeds hands out the next, with `expiresAt` the clock plus `ttlMs`.

<a id="scenario.lease.acquire-held"></a>
**scenario.lease.acquire-held** · MUST · rows — `acquire` while a holder holds it answers `{ ok: false, heldBy }`.

<a id="scenario.lease.renew"></a>
**scenario.lease.renew** · MUST · rows — `renew` answers `{ ok: true, expiresAt }` for the holder's lease and `{ ok: false, error: "LeaseLost" }` for any other, a lease it once handed out included.

<a id="scenario.lease.release"></a>
**scenario.lease.release** · MUST · rows — `release` is recorded `{ executor, unfinished }`, `executor` the `executorId` whose acquire was handed that lease and `unfinished` as given (`false` when absent), whether or not the lease still holds; the holder's lease frees it.

<a id="scenario.lease.abandoned"></a>
**scenario.lease.abandoned** · MUST · rows — `abandoned` lists nothing; `holder` answers the holder, if any.

<a id="scenario.lease.at-once"></a>
**scenario.lease.at-once** · MUST · rows — Lease calls answer at once and are never in flight.

<a id="scenario.step.run"></a>
**scenario.step.run** · MUST · rows — `{ run, result }`: `run("run-1")` on that executor, not awaited; what it returns must be `result` (`{ status, head, refusal? }`), or `"rejects"` when the call fails rather than returning (a `run` after `stop()`).

<a id="scenario.step.push"></a>
**scenario.step.push** · MUST · rows — `{ push }`: `inbox.push({ runId: "run-1", input: push })`, awaited; a push refused is a problem.

<a id="scenario.step.answer"></a>
**scenario.step.answer** · MUST · rows — `{ answer }`: answers the earliest held call of that intent id not yet answered; none is a problem.

<a id="scenario.step.expire"></a>
**scenario.step.expire** · MUST · rows — `{ expire: true }`: the lease lets go of its holder, as one that ran out would: another executor may acquire it, and the holder's renewals answer `LeaseLost`.

<a id="scenario.step.expire.no-release"></a>
**scenario.step.expire.no-release** · MUST · rows — `{ expire: true }` records no release.

<a id="scenario.step.fault"></a>
**scenario.step.fault** · MUST · rows — `{ fault: { "<port>.<op>": mode } }`: from then on that op of the executors' log store, inbox or lease answers by its mode; a faulted call never reaches the world, so it records nothing, a release included, and is never in flight at a rest:

| key       | when                         | answer                                               |
| --------- | ---------------------------- | ---------------------------------------------------- |
| `answers` | `answers`                    | as it always does                                    |
| `rejects` | `rejects`                    | rejects, as a service out of reach does              |
| `hangs`   | `hangs`                      | waits until its signal is aborted, then rejects      |
| `owed`    | `owed`, of `logStore.append` | as it always does, an append taken with `owed: true` |
| `result`  | `{ result }`                 | answers that result, the store never asked           |

<a id="scenario.step.await"></a>
**scenario.step.await** · MUST · rows — `{ await }`: waits for that executor's last `run` to return.

<a id="scenario.step.await.bounded"></a>
**scenario.step.await.bounded** · MUST · rows — A runner bounds the wait of `{ await }`.

Why: the run waits on something the world will never do.

<a id="scenario.step.wait"></a>
**scenario.step.wait** · MUST · rows — `{ wait }`: that many milliseconds pass for the executors' own timers (their renewals), and what they start runs meanwhile. A runner whose timers it controls may move them on at once; one that does not waits in real time.

<a id="scenario.step.stop"></a>
**scenario.step.stop** · MUST · rows — `{ stop }`: that executor's `stop()`, awaited, its wait bounded as `{ await }`'s is.

<a id="scenario.rest.answers"></a>
**scenario.rest.answers** · MUST · rows — After each step the executors rest; then the runner answers one call due an answer at a rest, the unanswered one whose intent has the lowest seq in the log, and rests again, until none is left.

<a id="scenario.rest.blocked"></a>
**scenario.rest.blocked** · MUST · rows — The executors rest when every one of them is blocked on the world.

<a id="scenario.rest.store-calls"></a>
**scenario.rest.store-calls** · MUST · rows — At rest no executor has a log store or inbox call in flight, but a `pull` with `waitMs` waiting on an empty inbox, which waits on the world.

<a id="scenario.rest.waiting"></a>
**scenario.rest.waiting** · MUST · rows — At rest no executor is doing anything but waiting on a held or hanging call, such a pull, or nothing (its `run` returned).

<a id="scenario.rest.own-timers"></a>
**scenario.rest.own-timers** · MUST · rows — An executor's own timers are not the world: a rest does not wait for a renewal at half the TTL or a pull's retry, and a scenario that needs a renewal sets a short `leaseTtlMs` and awaits the run (`renewal-refused`).

<a id="scenario.rest.detect"></a>
**scenario.rest.detect** · MAY · unchecked — A runner detects rest however its language allows.

<a id="scenario.end.stop"></a>
**scenario.end.stop** · MUST · rows — Once the steps are done, or a step fails, the runner calls every executor's `stop()` and waits for all of them, so every `run` has returned or rejected (the results, one per `run` step, in step order).

<a id="scenario.end.read"></a>
**scenario.end.read** · MUST · rows — Only once every executor has stopped does the runner read the log and pull what is still queued: a `pull` of at most 1000 with no `waitMs`, its inputs' ids in order.

<a id="scenario.compare.problems"></a>
**scenario.compare.problems** · MUST · rows — The scenario fails when a problem was recorded.

<a id="scenario.calls.set"></a>
**scenario.calls.set** · MUST · rows — `expect.calls` is the set of driven calls, written in the log order of their intents; the order in which an executor starts them is not compared.

Why: the step order of an executor binds no other executor (`panel-executor-order`): a threaded executor may start one batch's calls in any order.

<a id="scenario.call.unlogged"></a>
**scenario.call.unlogged** · MUST · rows — A driven call whose intent's append the log store has not answered ok records a problem.

<a id="scenario.call.unfenced"></a>
**scenario.call.unfenced** · MUST · rows — A non-empty append, or a driven call, under a lease the log store has not yet taken an append under (its fence) records a problem.

<a id="scenario.decision.stored-cause"></a>
**scenario.decision.stored-cause** · MUST · rows — A `decide` whose cause is an event the log already holds records a problem, but the `started` cause, whose event a node appended alone.

<a id="scenario.ack.unstored"></a>
**scenario.ack.unstored** · MUST · rows — An `inbox.ack` of an input the log does not yet record, as itself or `input.refused`, records a problem, but an input that leaves no record (`isUnrecorded` of the log as the store holds it).

<a id="scenario.director.hash"></a>
**scenario.director.hash** · MUST · rows — A `directors(ref, hash)` call whose `hash` is not the one the run is under in the log as the store holds it (`directorHash`, else `startHash`, else none) records a problem.

<a id="scenario.row"></a>
**scenario.row** · MUST · rows — A scenario runs as a row of subject `executor.scenario`: the testee, an executor given a scripted world, is given the scenario without `id`, `rule`, `rules` and `expect`, each `run` step without its `result`, and answers:

| key        | field      | what it holds                                                                                     |
| ---------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `results`  | `results`  | each run's result, in step order                                                                  |
| `log`      | `log`      | the entries appended after `log`                                                                  |
| `calls`    | `calls`    | every call record ([scenario.call.record](#scenario.call.record)), in the log order of its intent |
| `releases` | `releases` | every release                                                                                     |
| `inbox`    | `inbox`    | the ids still queued                                                                              |
| `order`    | `order`    | what the executors did at their ports, in order ([scenario.order](#scenario.order))               |
| `problems` | `problems` | the problems its world recorded                                                                   |

<a id="scenario.order"></a>
**scenario.order** · MUST · rows — `expect.order` is a pattern over what the executors did at their ports, one entry each as the world saw it, naming only what a rule fixes:

| key       | when                                    | answer                                                       |
| --------- | --------------------------------------- | ------------------------------------------------------------ |
| `acquire` | an `acquire` that was granted           | `acquire`                                                    |
| `fence`   | an append of no events answered ok      | `fence`                                                      |
| `log`     | an append of events answered ok         | `log <seq>`, or `log <first>-<last>` for a batch             |
| `call`    | a driven call made, aborted or answered | `call <intentId>`, `abort <intentId>` or `answer <intentId>` |
| `put`     | a blob put answered                     | `put`                                                        |
| `ack`     | an input acked                          | `ack <inputId>`                                              |
| `release` | a `release` asked                       | `release`                                                    |

Why: one executor's step order binds no other.

<a id="scenario.row.compare"></a>
**scenario.row.compare** · MUST · rows — The runner fails a scenario row when `problems` is not empty, `results` or `log` differ, `releases`, `inbox` or `order` differ when expected, or `calls` does not match `{ "$set": expect.calls }`, each field an entry names `$exact`, under the matching rule.

<a id="scenario.compare.envelope"></a>
**scenario.compare.envelope** · MUST · rows — The scenario fails when an appended event's `v` is not 1, its `runId` not `run-1`, its `at` not `clock`, its `causationId` names no event of the log, or two events of the log share an `id`.

<a id="scenario.compare.lists"></a>
**scenario.compare.lists** · MUST · rows — The scenario fails when the results are not the steps' `result`s, the appended entries not `expect.log`, the releases not `expect.releases`, or the queued ids not `expect.inbox`.

<a id="scenario.compare.exact"></a>
**scenario.compare.exact** · MUST · rows — Each list is compared item by item, the same length, each item exactly (no key missing, no key more, arrays item by item).

<a id="scenario.compare.calls"></a>
**scenario.compare.calls** · MUST · rows — The scenario fails when the calls are not the set `expect.calls`: as many, each entry matched by a call of its own, compared exactly on the fields the entry names, the rest of the record ignored.

<a id="scenario.compare.absent-key"></a>
**scenario.compare.absent-key** · MUST · rows — A key whose value is absent is a key not there, on either side.

<a id="scenario.compare.text"></a>
**scenario.compare.text** · MUST · rows — Within an exact comparison a matcher stands in for a value where the spec leaves the wording to the implementation: `{ "$text": [parts] }` is any string holding each part, so `{ "$text": [] }` is any string.

<a id="scenario.compare.fixed-messages"></a>
**scenario.compare.fixed-messages** · MUST · unobservable — Messages a section fixes word for word are written out.

<a id="scenario.compare.partial"></a>
**scenario.compare.partial** · MUST · rows — A `cause` or `state` pattern is partial: every key it names must hold, at any depth, and the actual value may have more; an array in it holds item for item, its length the same, each item partial.

<a id="scenario.compare.exact-matcher"></a>
**scenario.compare.exact-matcher** · MUST · rows — `{ "$exact": value }` inside a `cause` or `state` pattern is `value` exactly, with no key more.

<a id="scenario.run.own-stores"></a>
**scenario.run.own-stores** · MAY · unchecked — An implementation in another language runs a scenario on its own executor over its own memory stores.

<a id="scenario.run.order"></a>
**scenario.run.order** · MUST · rows — A runner runs a scenario so: check and append `log`, build the director, the driven ports and the lease from the file, perform the steps with the rest rule ([scenario.rest.answers](#scenario.rest.answers)), stop every executor, and compare.

## conformance

<a id="conformance.transition.result"></a>
**conformance.transition.result** · MUST · rows

Type: [`validateTransition`](../../EXPORTS.md), [`TransitionResult`](../../EXPORTS.md)

Example `transitions/accepted.jsonl#`:

```json
{}
```

<a id="conformance.transition.first-broken"></a>
**conformance.transition.first-broken** · MUST · rows — `validateTransition` checks the rules of the table below in order and refuses an event with the first it breaks: `rule` its id, `code` its code.

<a id="conformance.transition.lenient"></a>
**conformance.transition.lenient** · MUST · rows — The projections themselves stay lenient, so any log can be read.

<a id="conformance.match.operators"></a>
**conformance.match.operators** · MUST · rows — A runner matches an answer by the operators the manifest's `operators` version names, each as `match/operators.jsonl` holds it (`$all` every operand, `$not` none, `$contains` some item, and the rest), and refuses a row using another rather than pass it.

Why: so a row means the same in every runner, and a runner never passes a row it cannot read.
