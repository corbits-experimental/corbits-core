# Role: executor

Generated from the rule records. Do not edit. Protocol 0.47.1.

An executor drives a director over the ports: it holds a run's lease, appends to its log and calls its ports.

## Contents

- [adapter](#adapter)
- [hub](#hub)
- [failure](#failure)
- [op](#op)
- [port](#port)
- [sidecar](#sidecar)
- [wire](#wire)
- [blob](#blob)
- [child](#child)
- [command](#command)
- [director-change](#director-change)
- [director-version](#director-version)
- [director](#director)
- [ending](#ending)
- [erase](#erase)
- [exec](#exec)
- [fork](#fork)
- [format](#format)
- [gate](#gate)
- [input](#input)
- [intent](#intent)
- [log](#log)
- [module-version](#module-version)
- [module](#module)
- [outcome](#outcome)
- [reading](#reading)
- [run](#run)
- [timer](#timer)
- [value](#value)

## adapter

<a id="adapter.inference.media.executor-keeps"></a>
**adapter.inference.media.executor-keeps** · MUST · unchecked — The executor keeps small blobs it has read, so an image a conversation carries is not fetched from the store every turn.

<a id="adapter.remote.transport-cases"></a>
**adapter.remote.transport-cases** · MUST · ts — `createRemotePorts` passes the executor group of conformance against a hub on memory adapters through every transport and codec the hub ships (`transportCases` ([wire.transport.suite](node.md#wire.transport.suite)), in `tests/hub`).

Why: the protocol may not depend on the hub.

<a id="adapter.remote.failed-append"></a>
**adapter.remote.failed-append** · MUST · unchecked — A failed call throws ([op.remote-error](#op.remote-error)); for an append that is the executor's crash-mid-append case (`executor.crash-mid-append`): the executor re-reads the head.

## hub

<a id="hub.claim.shared"></a>
**hub.claim.shared** · MAY · unchecked — Executors holding different directors, or different versions of one, share one hub ([director-version.claim.offered](hub.md#director-version.claim.offered), [exec.resolve.unresolved](#exec.resolve.unresolved)).

<a id="hub.workers.refused"></a>
**hub.workers.refused** · MUST · ts — The hub refusing a worker stops it: the worker stops claiming and its `stopped` rejects with an error that names the hub, the status and what to fix.

Why: no retry fixes a refused token, a wrong path or a claim the hub calls `unfit` ([op.work.refused](#op.work.refused)).

<a id="hub.workers.stopped"></a>
**hub.workers.stopped** · MUST · unchecked — A process that awaits `stopped`, as `apps/worker` does, ends on it; one that does not leaves it to the runtime as an unhandled rejection.

<a id="hub.workers.on-error"></a>
**hub.workers.on-error** · MUST · ts — Everything else a worker carries on from and tells its `onError`, by default a line on stderr.

<a id="hub.workers.retried"></a>
**hub.workers.retried** · MUST · ts — A claim the hub could not answer and a run whose cycle threw are both tried again after `backoffMs`.

<a id="hub.workers.run-refused"></a>
**hub.workers.run-refused** · MUST · ts — A run this worker cannot run (`refused (<code>): ...`) the worker does not try again and the hub offers to another worker.

<a id="hub.workers.refusal-unwritten"></a>
**hub.workers.refusal-unwritten** · MUST · ts — A refusal writes nothing to a log: the run is as it was, its lease released unfinished if one was taken.

Why: a log records what happened to a run, never why nothing is.

## failure

<a id="failure.interrupted.caller"></a>
**failure.interrupted.caller** · MAY · unchecked — `interrupted` says the port may or may not have acted, so whether to try again is the caller's to judge: an op without side effects beyond cost may be re-issued.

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

<a id="op.identity.first"></a>
**op.identity.first** · MUST · unchecked — An executor calls `work.identity` before it claims.

<a id="op.work.refused"></a>
**op.work.refused** · MUST · rows — An executor takes any 4xx answer to `work.identity` or a claim but 408 and 429 as the node refusing it, which no retry fixes (`conformance/work/claim-answers.jsonl`).

<a id="op.work.retried"></a>
**op.work.retried** · MUST · rows — An executor tries `work.identity` or a claim again after any other failure.

## port

<a id="port.log.owed.released"></a>
**port.log.owed.released** · MUST · ts — The appender answered `owed: true` releases the run `unfinished`.

<a id="port.ops.output.bytes-put"></a>
**port.ops.output.bytes-put** · MUST · unchecked — The executor puts the bytes a port's output hands over into the run before it records the outcome.

<a id="port.ops.hydrate.recovery"></a>
**port.ops.hydrate.recovery** · MAY · unchecked — Recovery, which calls only idempotent ops again ([intent.recovery.reissue](#intent.recovery.reissue)), may hydrate them from the state it holds.

<a id="port.inference.sent"></a>
**port.inference.sent** · MUST · rows — The sent `turns` are the first `conversation` entries (none when absent) of the run's `conversation` view as of the intent, then the issued `turns`.

<a id="port.inference.sent.merged"></a>
**port.inference.sent.merged** · MUST · rows — Consecutive user turns are sent as one whose `tool_result` blocks come first.

<a id="port.inference.sent.compacted"></a>
**port.inference.sent.compacted** · MUST · rows — A compaction in the run's `conversation` view shows as its `turn.compacted` ([conversation.compacted](../common/conversation.md#conversation.compacted)).

<a id="port.ops.transient"></a>
**port.ops.transient** · MUST · types

Type: [`TransientStore`](../../EXPORTS.md)

<a id="port.module.served"></a>
**port.module.served** · MUST · unchecked — A module adapter is not a port of `Ports`: a module's ops are served by an adapter given under the module's name, beside the ports (`ExecutorOptions.ports.<module>`, and through it `@corbits-experimental/core-local`'s `ports`, a worker's `ports`).

<a id="port.module.key"></a>
**port.module.key** · MUST · ts — A module call's `key` is the intent's idempotency key as given, or else `<runId>/<intentId>`, the same on every attempt and recovery of a call.

<a id="port.module.key.default"></a>
**port.module.key.default** · MUST · ts — A default key is never the same in two runs.

<a id="port.module.key.given"></a>
**port.module.key.given** · MUST · ts — A key a director gives is shared by every run that gives it.

<a id="port.module.invalid-output"></a>
**port.module.invalid-output** · MUST · ts — A module adapter's output that does not fit the op's output shape is recorded `invalid-output`.

<a id="port.blobs.put.size"></a>
**port.blobs.put.size** · MUST · rows — `put` states the content's `size` before its bytes when the sender knows it, and leaves it out for bytes still being made, a recording say.

## sidecar

<a id="sidecar.spec.env-no-material"></a>
**sidecar.spec.env-no-material** · MUST · unchecked — `env` never holds material.

## wire

<a id="wire.transport.client"></a>
**wire.transport.client** · MUST · types

Type: [`ClientTransport`](../../EXPORTS.md)

<a id="wire.transport.remote-ports"></a>
**wire.transport.remote-ports** · MUST · unchecked — `createRemotePorts` picks the transport the endpoint's scheme names, HTTP for `https:` and `http:`, WebSocket for `wss:` and `ws:`, unless it is given one, and JSON unless given a `codec`.

<a id="wire.http.connection.reconnects"></a>
**wire.http.connection.reconnects** · MUST · ts — A client whose connection closed reconnects and calls again.

<a id="wire.ws.connection"></a>
**wire.ws.connection** · MUST · ts — One connection per client, opened at the first call and again at the first call after it closed.

<a id="wire.ws.connection.in-flight"></a>
**wire.ws.connection.in-flight** · MUST · ts — A call in flight when the connection closes rejects.

<a id="wire.endpoint.judged"></a>
**wire.endpoint.judged** · MUST · ts — The client holds the rule, and judges the endpoint when it is made, before any call.

Why: a node cannot see TLS a proxy ended in front of it.

<a id="wire.endpoint.refusal"></a>
**wire.endpoint.refusal** · MUST · types

Type: [`endpointRefusal`](../../EXPORTS.md), [`EndpointOptions`](../../EXPORTS.md), [`EndpointRefusal`](../../EXPORTS.md)

<a id="wire.endpoint.grammar"></a>
**wire.endpoint.grammar** · MUST · rows — The endpoint is ASCII text judged as written, nothing normalised, so the string judged is the string dialed:

```
endpoint = scheme "://" host [ ":" port ] [ path ]
scheme   = "https" | "wss" | "http" | "ws"
host     = name | ipv4 | "[" ipv6 "]"
name     = label *( "." label )              ; a-z 0-9 "-", no "-" at either end;
                                             ; the last label not all digits
ipv4     = octet "." octet "." octet "." octet  ; 0-255, no leading zero
ipv6     = lowercase hex groups, at most one "::"
port     = 1-65535, no leading zero
path     = "/" *( printable ASCII but space "?" "#" "\" )
```

Example `transport/endpoints.jsonl#https-to-any-host`:

```json
{ "given": { "endpoint": "https://hub.example" }, "answer": "accepted" }
```

<a id="wire.endpoint.reasons"></a>
**wire.endpoint.reasons** · MUST · rows — The first case that applies answers.

| #   | key               | when                                                                                                                                  | answer            | example                                                                   |
| --- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------- |
| 1   | `userinfo`        | the endpoint's authority holds `@`                                                                                                    | `userinfo`        | `transport/endpoints.jsonl#a-backslash-in-the-path`                       |
| 2   | `not-an-endpoint` | the endpoint's text is not the grammar's: upper case, percent-encoding, a query, a fragment, a trailing dot or anything else it lacks | `not-an-endpoint` | `transport/endpoints.jsonl#an-ipv4-address-in-shorthand-is-not-one-127-1` |
| 3   | `scheme`          | the endpoint's scheme is none of the four                                                                                             | `scheme`          | `transport/endpoints.jsonl#a-scheme-outside-the-table`                    |
| 4   | `tls-option`      | `ca` or `pin` is given with `http` or `ws`, the `pin` is not `sha256/<base64 of 32 bytes>`, or the `ca` is no PEM certificate         | `tls-option`      | `transport/endpoints.jsonl#ca-on-http-which-has-no-certificate`           |
| 5   | `not-loopback`    | the endpoint is `http` or `ws` to a host that is not loopback, unless `insecure: true`                                                | `not-loopback`    | `transport/endpoints.jsonl#http-to-a-host-on-the-lan`                     |

Example `transport/endpoints.jsonl#http-to-a-host-on-the-lan`:

```json
{
  "given": { "endpoint": "http://hub.lan" },
  "answer": { "refused": { "code": "not-loopback" } }
}
```

<a id="wire.endpoint.userinfo.message"></a>
**wire.endpoint.userinfo.message** · MUST · ts — The `userinfo` message never repeats the endpoint.

<a id="wire.endpoint.insecure"></a>
**wire.endpoint.insecure** · MUST · rows — `insecure: true` lifts `not-loopback` and no other reason.

Example `transport/endpoints.jsonl#insecure-true-lifts-not-loopback-http-to-a-host-on-the-lan`:

```json
{
  "given": { "endpoint": "http://hub.lan", "insecure": true },
  "answer": "accepted"
}
```

<a id="wire.endpoint.loopback"></a>
**wire.endpoint.loopback** · MUST · rows — Loopback is exactly `localhost`, a dotted quad whose first octet is 127, or `[::1]`.

Example `transport/endpoints.jsonl#http-to-localhost-which-is-loopback`:

```json
{ "given": { "endpoint": "http://localhost:8080" }, "answer": "accepted" }
```

<a id="wire.endpoint.loopback.not"></a>
**wire.endpoint.loopback.not** · MUST · rows — `0.0.0.0`, `[::]`, an IPv4-mapped IPv6 address and any other name under `localhost` are not loopback.

Example `transport/endpoints.jsonl#0-0-0-0-is-the-unspecified-address-not-loopback`:

```json
{
  "given": { "endpoint": "http://0.0.0.0:8080" },
  "answer": { "refused": { "code": "not-loopback" } }
}
```

Why: a resolver may send them off the machine.

<a id="wire.endpoint.loopback.direct"></a>
**wire.endpoint.loopback.direct** · MUST · ts — A loopback endpoint is dialed directly, never through a proxy the environment names.

Why: a proxy would read the token in clear.

<a id="wire.tls.ca"></a>
**wire.tls.ca** · MUST · rows — `ca` is the PEM of the CA the node's certificate chains to, in place of the platform's.

<a id="wire.tls.pin"></a>
**wire.tls.pin** · MUST · rows — `pin` is the `sha256/<base64>` of the SHA-256 of the node certificate's SubjectPublicKeyInfo, checked besides the chain and the host name, at every connection, a reconnect's too.

<a id="wire.tls.no-redirect"></a>
**wire.tls.no-redirect** · MUST · rows — No call follows a redirect.

Why: one would carry the call, and maybe the credential, to an endpoint nobody judged.

<a id="wire.tls.handshakes"></a>
**wire.tls.handshakes** · MUST · rows

| key                   | when                                                                                                | answer                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `trusted`             | an `https` or `wss` call to a peer whose certificate the `ca` and `pin` admit                       | the credential is sent                                         |
| `wrong-host`          | an `https` or `wss` call to a peer with a certificate for another host                              | the credential is withheld, the call failing before it is sent |
| `untrusted-ca`        | an `https` or `wss` call to a peer with a certificate from an untrusted CA                          | the credential is withheld, the call failing before it is sent |
| `pin-mismatch`        | an `https` or `wss` call to a peer with a certificate with another key                              | the credential is withheld, the call failing before it is sent |
| `redirect`            | an `https` or `wss` call that is redirected, as its target sees it                                  | the credential is withheld, the call failing before it is sent |
| `reconnect-untrusted` | an `https` or `wss` call to a peer whose certificate changed to an untrusted one across a reconnect | the credential is withheld, the call failing before it is sent |

## blob

<a id="blob.spill.writer-inline"></a>
**blob.spill.writer-inline** · MUST · ts — A writer appends every value of its own inline.

Why: Only the node spills: only the node knows its threshold.

<a id="blob.spill.input-as-pulled"></a>
**blob.spill.input-as-pulled** · MUST · ts — An input a writer records is the node's, appended as pulled, its spilled values empty and named in its `blobs`, which the node leaves as they are.

<a id="blob.bytes.hand-over"></a>
**blob.bytes.hand-over** · MUST · types

Type: [`bytes`](../../EXPORTS.md), [`ByteSource`](../../EXPORTS.md)

## child

<a id="child.serve.executor-options"></a>
**child.serve.executor-options** · MUST · unchecked — An executor's options are a `DutyNode` as they stand.

## command

<a id="command.waits"></a>
**command.waits** · MUST · rows — A decision that returns no `issue`, `complete` or `fail` waits for the next cause.

<a id="command.empty"></a>
**command.empty** · MUST · rows — An empty list of commands is legal.

<a id="command.issue.closed"></a>
**command.issue.closed** · MUST · rows — Every issued input is closed: a key its op does not take fails the run with `invalid-commands`, the message naming the op and the key (`issue of inference.complete: input.turnz must be removed`).

## director-change

<a id="director-change.recorded"></a>
**director-change.recorded** · MUST · rows — An executor that opens a run whose current `directorHash` (the latest `director.resolved`) differs from the hash of the director it resolved records the change before anything is decided under it.

<a id="director-change.event"></a>
**director-change.event** · MUST · rows — The first batch in which that executor calls `decide` has, right after its cause, a `director.resolved` naming the same `directorRef` and the new hash, with that cause as its `causationId`.

<a id="director-change.staged"></a>
**director-change.staged** · MUST · rows — That `director.resolved` is staged before `decide` is called, so `decide` sees the state with it applied.

<a id="director-change.stays"></a>
**director-change.stays** · MUST · rows — That `director.resolved` stays whatever `decide` returns: an empty list, or commands the run then fails on and none of which is appended, or a throw.

<a id="director-change.no-decide"></a>
**director-change.no-decide** · MUST · rows — A batch that calls no `decide` (an input refused or already in the log, an outcome after the terminal event) records nothing (scenario `resolved-before-decide`).

## director-version

<a id="director-version.resolve"></a>
**director-version.resolve** · MUST · rows — An executor resolves a run with `directors(ref, hash)`.

## director

<a id="director.cause.module"></a>
**director.cause.module** · MUST · ts — A director that carries a module is also given its causes (`ModuleCause`, part of `Cause`): the module's inputs and the outcomes of its ops.

<a id="director.cause.module.none"></a>
**director.cause.module.none** · MUST · ts — A director that carries no module is never given a module's cause.

<a id="director.cause.executor-appended"></a>
**director.cause.executor-appended** · MUST · rows — The decisions the executor appends for the director, `run.completed` and `run.failed` for `complete` and `fail`, and `run.cancelled`, name the cause's event as `causationId` too ([event.causation.cause](../common/event.md#event.causation.cause)).

<a id="director.recovery.outcome"></a>
**director.recovery.outcome** · MUST · rows — Recovery is the executor appending an outcome for every in-flight intent (the re-dispatched result for an idempotent op, `interrupted` otherwise) and calling `decide` with an `outcome` cause for each, exactly as if the port had answered.

<a id="director.intent-id.honoured"></a>
**director.intent-id.honoured** · MUST · rows — The executor honours the `intentId` a director names.

Why: which lets a director encode purpose in the id deterministically.

## ending

<a id="ending.sidecars.stopped"></a>
**ending.sidecars.stopped** · MUST · rows — The executor ends the batch that holds a terminal event with an `intent.isolation.stop` for each sidecar the run's `isolation` view holds `live` after that event, whatever the director decided.

<a id="ending.sidecars.intent-id"></a>
**ending.sidecars.intent-id** · MUST · rows — Each such stop has `intentId` `stop-<hash>` (`<hash>` the `fnv1a64` of the sidecar id).

<a id="ending.sidecars.called"></a>
**ending.sidecars.called** · MUST · rows — The executor calls the stops although the run has ended, never aborts them for it, and records their outcomes after the terminal event, where nothing decides on them.

Why: A sidecar left running outlives its run, so only a halt (a lost lease, or the executor's own `stop()`) aborts its stop.

<a id="ending.sidecars.cancelled"></a>
**ending.sidecars.cancelled** · MUST · rows — A cancelled run, which may issue nothing, stops its sidecars too.

## erase

<a id="erase.executor-deletes-none"></a>
**erase.executor-deletes-none** · MUST · rows — An executor deletes no blob, so what the inputs it refuses spilled waits for `eraseUnnamed`, `eraseRun` or `deleteRun`.

Why: so what the inputs it refuses spilled waits for `eraseUnnamed`, `eraseRun` or `deleteRun`.

## exec

<a id="exec.cycle.no-log"></a>
**exec.cycle.no-log** · MUST · rows — A log with no `run.started` is `idle` at head 0.

<a id="exec.cycle.format"></a>
**exec.cycle.format** · MUST · ts — An event of a format the executor does not know is `refused`, `unsupported-format`: nothing is written and no lease is taken.

<a id="exec.cycle.blobs-absent"></a>
**exec.cycle.blobs-absent** · MUST · ts — A run that has not ended whose state holds a value the executor's blob store does not hold (none is held with no blob store) is `refused`, `blobs-absent` ([reading.absent.not-driven](#reading.absent.not-driven)): nothing is written and no lease is taken.

<a id="exec.cycle.blobs-absent.message"></a>
**exec.cycle.blobs-absent.message** · MUST · ts — The `blobs-absent` message names each such value's seq, path and blob.

<a id="exec.cycle.absent.unheld"></a>
**exec.cycle.absent.unheld** · MUST · unchecked — An absent value the state does not hold was erased once nothing needed it and is read as absent.

<a id="exec.cycle.absent.ended"></a>
**exec.cycle.absent.ended** · MUST · ts — An ended run reads as it is, absent values and all.

Why: Nothing is decided on an ended run.

<a id="exec.resolve"></a>
**exec.resolve** · MUST · unchecked — The executor resolves `run.started.directorRef` and the hash the run is under with `directors`, and folds the run with the director's modules.

<a id="exec.resolve.unresolved"></a>
**exec.resolve.unresolved** · MUST · rows — A run that resolves to `undefined` and has not ended is `unresolved`: nothing is written and no lease is taken.

Why: An executor that has the director runs it.

<a id="exec.resolve.unserved-module"></a>
**exec.resolve.unserved-module** · MUST · ts — A director that carries a module none of `ports` serves (no adapter under its name, or one without an op the module has) is `refused`, with a `refusal` Failure coded `unserved-module`: nothing is written and no lease is taken.

<a id="exec.resolve.unserved-module.message"></a>
**exec.resolve.unserved-module.message** · MUST · ts — The `unserved-module` message is the sentence a node throws when it is built with such a director: `director "order" uses payments@1, and no "payments" adapter was given`.

<a id="exec.resolve.fail-unresolved"></a>
**exec.resolve.fail-unresolved** · MUST · rows — An executor given `failUnresolved`, which says of the run's ref that no version of it is held, instead fails the run once it has fenced (step 4), in one batch that decides nothing else ([log.append.cause-batch.unresolved](#log.append.cause-batch.unresolved)).

<a id="exec.resolve.fail-unresolved.batch"></a>
**exec.resolve.fail-unresolved.batch** · MUST · rows — That batch is `run.failed` with code `director-not-found`, caused by `run.started`, preceded on a log that is only `run.started` by `director.resolved` with an empty `directorHash`.

<a id="exec.lease.busy"></a>
**exec.lease.busy** · MUST · rows — The executor acquires the run's lease as `executorId`; held by another, it returns `busy`.

<a id="exec.lease.renew"></a>
**exec.lease.renew** · MUST · rows — The executor renews the lease while it holds it.

<a id="exec.lease.release"></a>
**exec.lease.release** · MUST · ts — The executor releases the lease on return: clean when the cycle ended `done` or `idle` and no append it made was answered `owed`, `unfinished` otherwise.

Why: The next holder is then found by `lease.abandoned`.

<a id="exec.fence.lost"></a>
**exec.fence.lost** · MUST · ts — Its fence refused, the executor returns `lost` having written nothing.

<a id="exec.recover.ended"></a>
**exec.recover.ended** · MUST · rows — Once the run has ended an intent in flight is recorded `aborted` without a call.

<a id="exec.recover.ended.stop"></a>
**exec.recover.ended.stop** · MUST · rows — Once the run has ended a stop of a sidecar in flight is re-dispatched.

<a id="exec.recover.ended.each"></a>
**exec.recover.ended.each** · MUST · rows — Whether the run has ended is read for each intent, so an outcome recovered before it that ends the run ends it for the rest.

<a id="exec.recover.order"></a>
**exec.recover.order** · MUST · rows — Recovery is sequential, in log order: each intent is re-dispatched or recorded, its outcome appended and decided on, before the next is handled (scenario `recover-in-log-order`).

Why: A crash at one point recovers to one log whatever the ports' timing.

<a id="exec.recover.hydrated"></a>
**exec.recover.hydrated** · MUST · rows — A re-dispatched op is hydrated from the state at recovery, which is the state as of its intent for every idempotent op.

<a id="exec.decide.per-cause"></a>
**exec.decide.per-cause** · MUST · rows — The executor then decides on each outcome as its call settles and on each input it pulls, one atomic batch per cause ([log.append.cause-batch](#log.append.cause-batch)).

<a id="exec.decide.once"></a>
**exec.decide.once** · MUST · rows — `decide` is called once per cause on the state with that cause applied.

<a id="exec.dispatch.order"></a>
**exec.dispatch.order** · MUST · rows — The intents a batch appends are dispatched once it is appended, and settle concurrently; the order they start in is the executor's.

Why: A slow inference never holds up a quick tool.

<a id="exec.cycle.done"></a>
**exec.cycle.done** · MUST · rows — The cycle goes on until the run has its terminal event and nothing in flight (`done`).

<a id="exec.cycle.idle"></a>
**exec.cycle.idle** · MUST · rows — The cycle goes on until the run waits with nothing in flight and nothing in its inbox (`idle`).

<a id="exec.dispatch.ended-batch"></a>
**exec.dispatch.ended-batch** · MUST · rows — An intent appended in the batch that ends the run is never called: it is recorded `aborted` after the terminal event, but a sidecar's stop, which is called.

<a id="exec.cycle.ended.no-pull"></a>
**exec.cycle.ended.no-pull** · MUST · rows — Once the run has ended the executor pulls no input while a call is in flight; when the last outcome is recorded it pulls what is queued and records each `input.refused` `run-ended` ([input.ended.refused](#input.ended.refused), scenario `ended-waits-for-calls`).

<a id="exec.append.valid"></a>
**exec.append.valid** · MUST · unchecked — Every event the executor appends passes `parseEvent` and `validateTransition` against the state before it.

<a id="exec.decide.invalid-transition"></a>
**exec.decide.invalid-transition** · MUST · rows — A decision that does not pass fails the run with `invalid-transition`, its `rule` the id of the rule broken and its message the validator's.

Why: the rule broken is in the log as data, and a code in the transition table is only the validator's own answer.

<a id="exec.decide.invalid-commands"></a>
**exec.decide.invalid-commands** · MUST · rows — Commands the executor cannot carry out fail the run with `invalid-commands`:

<a id="exec.decide.throws"></a>
**exec.decide.throws** · MUST · rows — A `decide` that throws fails the run with `director-error`, its message naming the director, the cause and what was thrown.

Why: a director's bug never wedges a run or loses an outcome.

<a id="exec.decide.failure-batch"></a>
**exec.decide.failure-batch** · MUST · rows — Each such failure of the run is appended in the cause's batch, caused by the cause, and none of the list's commands is.

<a id="exec.module.command"></a>
**exec.module.command** · MUST · ts — A module's command is checked against the module's shapes.

<a id="exec.module.served"></a>
**exec.module.served** · MUST · ts — An `intent.<module>:<op>` is served by the adapter under the module's name, called with the call's `PortContext` and `key`, the intent's as given or `<runId>/<intentId>`.

<a id="exec.dispatch.invalid-output"></a>
**exec.dispatch.invalid-output** · MUST · rows — An output that fails its op's schema is recorded as a failed outcome with `invalid-output` naming the op and the field (`tools.run answered an output the protocol cannot record: result.content must be ...`).

<a id="exec.input.acked"></a>
**exec.input.acked** · MUST · rows — The executor appends each pulled input once, deduplicating on `inputId` ([input.id.dedup](#input.id.dedup)), and acks it once appended (or already in the log).

<a id="exec.cancel.wins"></a>
**exec.cancel.wins** · MUST · rows — Cancel wins, whatever its `decide` returned or threw, and the terminal event may land with calls in flight ([ending.in-flight](director.md#ending.in-flight), [outcome.ended.aborted](#outcome.ended.aborted)).

<a id="exec.dispatch.port-throws"></a>
**exec.dispatch.port-throws** · MUST · rows — A port that throws gets a failed outcome with `port-error`.

<a id="exec.dispatch.port-not-given"></a>
**exec.dispatch.port-not-given** · MUST · rows — An intent for a driven port the executor was not given gets a failed outcome with `port-error`, its message naming the port.

<a id="exec.dispatch.tools-list"></a>
**exec.dispatch.tools-list** · MUST · rows — An intent for `tools.list` on an executor not given the tools port answers `{ tools: [] }` instead.

Why: A node with no tools port has no tools to list.

<a id="exec.dispatch.hydrated"></a>
**exec.dispatch.hydrated** · MUST · rows — A driven port is called with `PortContext` and the intent's input hydrated from the run's state as of the intent.

<a id="exec.dispatch.redacted"></a>
**exec.dispatch.redacted** · MUST · rows — Only `redactOutcome`'s output reaches the log.

<a id="exec.lost"></a>
**exec.lost** · MUST · rows — Losing the lease (its fence refused, a renewal refused or unconfirmed, any append refused) aborts the executor's calls, appends nothing more, does not release the lease and returns `lost`.

Why: Only the store's fencing would catch a late write, so an unconfirmed renewal counts as lost. The lease is not released: the store has already handed it on, or may have.

<a id="exec.lost.next-holder"></a>
**exec.lost.next-holder** · MUST · rows — The next holder of a lease an executor lost recovers from the log.

<a id="exec.lease.unconfirmed"></a>
**exec.lease.unconfirmed** · MUST · rows — A lease whose release the store did not confirm (it could not be reached, or a renewal could not be confirmed) is renewed by its lease on the executor's next `run` of that run before it acquires anew.

Why: A store's brief outage does not keep the executor from its own run for the lease's TTL.

<a id="exec.stop"></a>
**exec.stop** · MUST · rows — `stop()` halts every run in progress (they return `lost`, their calls aborted, their leases released `unfinished` even when the stop aborted an append in flight) and resolves once they have.

<a id="exec.stop.rejects"></a>
**exec.stop.rejects** · MUST · rows — Once `stop()` is called, `run` rejects.

<a id="exec.halt"></a>
**exec.halt** · MUST · rows — A halted run, by `stop()` or a lost lease, aborts the signal of every call it made and appends nothing more.

<a id="exec.halt.no-wait"></a>
**exec.halt.no-wait** · MUST · rows — A halted run does not wait for its calls to answer, and an answer that comes after is dropped, the intent left in flight for the next holder to recover (scenario `stopped`).

<a id="exec.keeps.implementation"></a>
**exec.keeps.implementation** · MAY · unchecked — What the executor keeps between calls, how many inputs it pulls at once and how long it waits for them are the implementation's.

<a id="exec.keeps.rebuildable"></a>
**exec.keeps.rebuildable** · MUST · rows — The executor keeps nothing it cannot rebuild from the log: a fresh executor reaches the same place.

<a id="exec.order.fence-first"></a>
**exec.order.fence-first** · MUST · ts — Under a lease it acquired, the executor makes no non-empty append and starts no driven call before its fencing append is answered ok.

Why: so a stale holder's late append cannot land after the new holder acted.

<a id="exec.order.call-open"></a>
**exec.order.call-open** · MUST · unchecked — The executor starts a driven call only for an intent that is open in the log as the store holds it at that moment.

Why: so no call acts on a read made before the fence.

<a id="exec.order.bytes-first"></a>
**exec.order.bytes-first** · MUST · unchecked — The executor puts an output's bytes in the blob store before the append whose event names them.

Why: so no log names bytes nobody holds.

<a id="exec.order.abort-after-end"></a>
**exec.order.abort-after-end** · MUST · unchecked — The executor aborts the calls still in flight at the end only after the append of the terminal event is answered.

Why: so no effect is cut short by an end that never landed.

<a id="exec.order.after-loss"></a>
**exec.order.after-loss** · MUST · unchecked — After a refused append, a refused or unconfirmed renewal, or `stop()`, the executor makes no append, starts no call, acks nothing and releases nothing under that lease.

Why: so a holder that lost the run never writes over its successor.

<a id="exec.order.lapsed"></a>
**exec.order.lapsed** · MUST · rows — The executor starts no driven call once its lease is past the last expiry the store confirmed, by the clock it was given.

Why: so a lapsed holder acts on nothing unfenced.

<a id="exec.order.release-last"></a>
**exec.order.release-last** · MUST · unchecked — The executor releases the lease only after its last append is answered and no call of its own is running.

Why: so no run is stranded with work its releaser still had in hand.

<a id="exec.order.no-acquire"></a>
**exec.order.no-acquire** · MUST · unchecked — A `run` that returns `idle`, `unresolved` or `refused` acquires no lease.

Why: so an executor that could drive the run is not kept from it.

## fork

<a id="fork.recovered"></a>
**fork.recovered** · MUST · ts — The executor that next holds the new run carries on from the cut: an intent in flight there is recovered.

## format

<a id="format.closed.executor"></a>
**format.closed.executor** · MUST · rows — The executor fails the command or the output that carried a key beyond the keys the format names (`invalid-commands`, `invalid-output`).

<a id="format.closed.input"></a>
**format.closed.input** · MUST · ts — The executor records an input that carried a key beyond the keys the format names as `input.refused`.

<a id="format.unknown.executor"></a>
**format.unknown.executor** · MUST · ts — An executor that meets a `v` it does not know answers `refused`, having written nothing and taken no lease.

Why: an executor that reads the format runs the run.

## gate

<a id="gate.late-answer"></a>
**gate.late-answer** · MUST · rows — An answer that comes before its gate opens or after it closes ([transition.gate-open](../common/transition.md#transition.gate-open)) is never appended as itself: the executor records it `input.refused`.

<a id="gate.principal.actor"></a>
**gate.principal.actor** · MUST · ts — The executor appends every input, so an input's envelope `actor` is the executor and never the person.

## input

<a id="input.ended.refused"></a>
**input.ended.refused** · MUST · rows — Once those calls have settled the executor pulls what is still queued for the run and records each input not already in the log `input.refused` after the terminal event (`run-ended`, "run <id> has ended").

<a id="input.ended.acked"></a>
**input.ended.acked** · MUST · rows — The executor acks every input it pulled for a run that has ended, so every input a node took has a record and none is left queued for a run that has ended.

<a id="input.envelope-added"></a>
**input.envelope-added** · MUST · rows — The executor adds the envelope to an input.

<a id="input.cancel.decided-once"></a>
**input.cancel.decided-once** · MUST · rows — `input.cancel` is decided on once.

<a id="input.cancel.other-commands"></a>
**input.cancel.other-commands** · MUST · rows — Any other command the decision on `input.cancel` returns (`issue`, `complete`, `fail`) is ignored, not an error.

<a id="input.cancel.appends-fail"></a>
**input.cancel.appends-fail** · MUST · rows — When one of them fails (an event the executor appends itself, an illegal transition) none of them is kept and no `run.failed` is written: the run still ends cancelled (scenario `cancel-drops-refused-appends`).

<a id="input.cancel.batch"></a>
**input.cancel.batch** · MUST · rows — The executor ends the batch of the decision on `input.cancel` with `run.cancelled` and the stops of the run's live sidecars, then aborts every other call in flight and appends each one's outcome (`aborted`) after it.

<a id="input.handed.no-sigs"></a>
**input.handed.no-sigs** · MUST · rows — The executor hands a director each input as the log records it, but for `sigs`: an input without its own, an `input.answer` whose `answer` is without its own.

Why: Signatures are a reader's to check, and kilobytes of proof have no place in what a director shows its model.

<a id="input.id.dedup"></a>
**input.id.dedup** · MUST · rows — `inputId` is minted by whoever pushed the input; the executor dedups on it, so a re-pushed input is appended once.

<a id="input.refused.in-place"></a>
**input.refused.in-place** · MUST · rows — An input the run cannot take is never appended as itself and never decided on.

<a id="input.refused.record"></a>
**input.refused.record** · MUST · rows — The executor appends `input.refused` in place of an input the run cannot take, naming the input's id and kind, and the refusal's `code` and `message`, and acks it.

<a id="input.refused.rule"></a>
**input.refused.rule** · MUST · rows — With `invalid-transition`, and only with it, `rule` names the transition rule the input broke; every other refusal has none.

Example `parse/valid.jsonl#an-input-refused-naming-the-transition-rule-broken`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "input.refused",
    "data": {
      "inputId": "stray",
      "kind": "input.answer",
      "code": "invalid-transition",
      "rule": "gate-open",
      "message": "gate g is not open"
    }
  },
  "answer": "accepted"
}
```

<a id="input.pulled"></a>
**input.pulled** · MUST · rows — The first case that applies answers.

| #   | key                  | when                                                                                                                               | answer                                                                        | message              |
| --- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------- |
| 1   | `redelivery`         | a pulled input whose `inputId` is already in the log, a redelivery                                                                 | acked, with nothing recorded and nothing decided, even once the run has ended |                      |
| 2   | `stale-firing`       | a pulled `input.timer` for a timer the run's `timers` view does not hold unfired, or pulled once the run has ended, a stale firing | acked, with nothing recorded and nothing decided, even once the run has ended |                      |
| 3   | `ended`              | a pulled input once the run has ended                                                                                              | `run-ended`                                                                   | `run <id> has ended` |
| 4   | `refused-pushed`     | a pulled `input.refused`, which is never pushed                                                                                    | `invalid-request`                                                             |                      |
| 5   | `unknown-module`     | a pulled module input, when the director carries no module of that name                                                            | `unknown-module`                                                              |                      |
| 6   | `invalid-input`      | a pulled module input, when the module has no such input or its data does not fit                                                  | `invalid-input`                                                               |                      |
| 7   | `unparsed`           | a pulled input whose event does not parse                                                                                          | `invalid-request`                                                             |                      |
| 8   | `too-large`          | a pulled input whose event is over `MAX_EVENT_BYTES` as stored                                                                     | `too-large`                                                                   |                      |
| 9   | `invalid-transition` | a pulled input `validateTransition` refuses, with the rule broken                                                                  | `invalid-transition`                                                          |                      |

<a id="input.timer.fired-twice"></a>
**input.timer.fired-twice** · MUST · rows — A firing pulled again carries the id `_timer-<timerId>`, so it is a redelivery (`r[input.pulled.redelivery]`), never refused `timer-held-unfired` (scenario `timer-fired-twice`).

<a id="input.fill"></a>
**input.fill** · MUST · rows — An executor fills each input it pulls before it decides on it, and appends it as it pulled it.

Why: the input is the node's, already in its stored form, so the log takes it as the inbox holds it and the node spills it once.

## intent

<a id="intent.records-issued"></a>
**intent.records-issued** · MUST · rows — An intent records the issued input and an outcome the recorded output.

Example `parse/valid.jsonl#a-intent-tools-run`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-answer",
    "seq": 8,
    "id": "run-answer-e8",
    "at": "2026-11-24T10:00:07.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "intent.tools.run",
    "data": {
      "intentId": "tool-1",
      "input": {
        "call": {
          "id": "call-1",
          "name": "publish",
          "arguments": { "title": "Tides" }
        },
        "grants": []
      }
    }
  },
  "answer": "accepted"
}
```

<a id="intent.differs-for-secrets"></a>
**intent.differs-for-secrets** · MUST · rows — The issued input and the recorded output differ from what the port receives and returns only where that would put secret material in the log.

<a id="intent.order"></a>
**intent.order** · MUST · rows — The executor appends the intent before calling the port, calls the port, and appends the outcome.

<a id="intent.recovery.reissue"></a>
**intent.recovery.reissue** · MUST · rows — On recovery the executor re-issues every in-flight intent whose port declares the operation idempotent.

<a id="intent.recovery.interrupted"></a>
**intent.recovery.interrupted** · MUST · rows — On recovery the executor fails the in-flight intents whose port does not declare the operation idempotent with `error.code = "interrupted"` and `retryable: false`.

Why: the call may have landed.

<a id="intent.ended.only-stops"></a>
**intent.ended.only-stops** · MUST · rows — Once the run has its terminal event the executor issues nothing more but the stops of its sidecars.

## log

<a id="log.append.fencing.first"></a>
**log.append.fencing.first** · MUST · rows — An executor sends a fencing append right after it acquires a lease, so the previous holder is fenced out before the new one has anything to write.

<a id="log.append.cause-batch"></a>
**log.append.cause-batch** · MUST · ts — An input or outcome event and the decision and intent events `decide` produced for it are appended in one atomic batch, so a log never holds a cause without its decision.

<a id="log.append.cause-batch.director-resolved"></a>
**log.append.cause-batch.director-resolved** · MUST · ts — The batch that decides on `run.started` begins with `director.resolved`, and so does, after its cause, the first batch decided under a changed director.

<a id="log.append.cause-batch.unresolved"></a>
**log.append.cause-batch.unresolved** · MUST · ts — The one decision appended without a cause in its batch is the `run.failed` of a run whose director a sole executor cannot resolve, caused by `run.started`.

## module-version

<a id="module-version.refused"></a>
**module-version.refused** · MUST · ts — An executor whose director carries a module that does not read a version the run declares answers `refused`, `refusal = { code: "module-version", message }`, having written nothing and taken no lease.

<a id="module-version.refused.message"></a>
**module-version.refused.message** · MUST · ts — The `module-version` message names the module and both versions, and what to write when the run's is older: `director "order" carries payments@2, which reads 2, and the run was written under payments@1; add reads: [1] to payments`.

## module

<a id="module.key.given"></a>
**module.key.given** · MUST · ts — A module's op is called with the intent's `key` as given, so two runs whose directors give the same key share the call.

<a id="module.key.default"></a>
**module.key.default** · MUST · ts — With no key the op is called with `<runId>/<intentId>`, the same on every attempt and recovery of the call and never shared by two runs.

<a id="module.key.recorded"></a>
**module.key.recorded** · MUST · ts — The log records what the provider saw: the key on the intent is the key the op was called with, or none for the default.

<a id="module.checked.command"></a>
**module.checked.command** · MUST · unchecked — The executor checks a director's command against the module's shapes before it is appended (`invalid-commands`).

<a id="module.checked.output"></a>
**module.checked.output** · MUST · unchecked — The executor checks an adapter's output against the module's shapes before it is recorded (`invalid-output`).

## outcome

<a id="outcome.ended.aborted"></a>
**outcome.ended.aborted** · MUST · rows — Once the run has its terminal event the executor aborts the other calls still in flight and appends their outcomes after the terminal event, and nothing decides on them.

## reading

<a id="reading.absent.not-driven"></a>
**reading.absent.not-driven** · MUST · ts — An executor refuses to drive a run that has not ended while its state holds a value that is absent.

Why: so a log copied to a store without its blobs waits for them rather than being decided on without them.

## run

<a id="run.unserved.code.director"></a>
**run.unserved.code.director** · MUST · rows — An executor refuses a director's `fail` with either code as `invalid-commands`.

<a id="run.failure.retry-after.adapter"></a>
**run.failure.retry-after.adapter** · MUST · ts — An adapter's Failure asking for longer is recorded `invalid-output`.

<a id="run.resolved.first"></a>
**run.resolved.first** · MUST · rows — The first executor to hold a run whose log is only `run.started` decides `started`.

<a id="run.resolved.batch"></a>
**run.resolved.batch** · MUST · rows — The batch for the `started` decision begins with `director.resolved`, which the executor appends and a director never does, naming the director it resolved and its hash ([transition.resolved-second](../common/transition.md#transition.resolved-second), [transition.resolved-names-director](../common/transition.md#transition.resolved-names-director)).

Why: A node cannot know the director's hash.

## timer

<a id="timer.stale.unheld"></a>
**timer.stale.unheld** · MUST · rows — A firing pulled for a timer the run does not hold unfired (never set, or cleared after it was queued) is acked with nothing recorded and nothing decided (`isStaleFiring(state, input)`, scenario `timer-cleared`).

<a id="timer.stale.ended"></a>
**timer.stale.ended** · MUST · rows — A firing pulled once the run has ended is acked with nothing recorded and nothing decided (`isStaleFiring(state, input)`, scenario `timer-firing-after-end`).

## value

<a id="value.ref.writer"></a>
**value.ref.writer** · MUST · unchecked — A conforming writer writes `text:` and `json:` refs only.

<a id="value.too-large.intent"></a>
**value.too-large.intent** · MUST · unchecked — The executor fails an intent whose output could not fit even with every payload spilled `too-large`, with the message `tooLarge` gives.

<a id="value.too-large.command"></a>
**value.too-large.command** · MUST · unchecked — The executor fails a command that would be too large the same way as an intent, before it appends.
