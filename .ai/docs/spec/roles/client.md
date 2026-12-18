# Role: client

Generated from the rule records. Do not edit. Protocol 0.47.1.

A client calls a node from outside: it starts runs, pushes inputs and reads views.

## Contents

- [hub](#hub)
- [op](#op)
- [wire](#wire)
- [director-version](#director-version)

## hub

<a id="hub.start.retry"></a>
**hub.start.retry** · MUST · rows — A client that names the `runId` can retry a start whose answer it never got: `POST /runs` answers 201, or 409 when the id already has a log (`r[run.start.requested.answers.exists]`).

<a id="hub.erase-runs.loop"></a>
**hub.erase-runs.loop** · MUST · ts — `eraseRuns({ labels, cancel? })` in `@corbits-experimental/core-client` lists the runs carrying `labels` not yet erased, erases each ended one, and lists again until none is left, answering `{ erased, refused }`.

<a id="hub.erase-runs.live"></a>
**hub.erase-runs.live** · MUST · ts — `eraseRuns` cancels each live one when given `cancel` (and is refused `run-live` for it otherwise) and asks to erase it until it has ended.

<a id="hub.remove-runs.ended-meanwhile"></a>
**hub.remove-runs.ended-meanwhile** · MUST · ts — `eraseRuns` and `deleteRuns` take a cancel refused `run-ended` as the run having ended, and remove it as any ended run.

Why: a run can end between the listing and its cancel: a child whose cancelled parent's end cancelled it first, or one that finished meanwhile.

<a id="hub.remove-runs.signal"></a>
**hub.remove-runs.signal** · MUST · ts — Once the query's `signal` aborts, `eraseRuns` and `deleteRuns` wait on no run to end: each they would wait on is refused with the last failure its removal was answered.

Why: an executor that holds a run and never takes its cancel keeps it live, and nothing else bounds the wait.

<a id="hub.delete-runs.loop"></a>
**hub.delete-runs.loop** · MUST · ts — `deleteRuns({ labels, cancel? })` in `@corbits-experimental/core-client` lists the runs carrying `labels`, erased whole or not, deletes each ended one with its log, and lists again until none is left, answering `{ deleted, refused }`.

Why: a run whose values stayed in its events, which `eraseRuns` is refused `values-inline`, can only be deleted.

<a id="hub.delete-runs.live"></a>
**hub.delete-runs.live** · MUST · ts — `deleteRuns` cancels each live one when given `cancel` (else is refused `run-live` for it) and asks to delete it while refused `run-live` or `run-busy`, until it has ended and is deleted, as `eraseRuns` does ([hub.erase.settles](hub.md#hub.erase.settles)).

<a id="hub.bytes.client-stream"></a>
**hub.bytes.client-stream** · MUST · ts — The client puts a stream chunked.

<a id="hub.auth.authenticate.reason-message"></a>
**hub.auth.authenticate.reason-message** · MUST · ts — The client's `HubError` carries the reason of a 401 as its message.

## op

<a id="op.door.unsigned-client"></a>
**op.door.unsigned-client** · MAY · unchecked — A client that appends to runs no executor was given, as the conformance suites do, calls with a token allowed to, on a node that signs nothing.

<a id="op.operator.client-security"></a>
**op.operator.client-security** · MUST · ts — The operator API's client is held to the same transport security.

<a id="op.failure-of.client"></a>
**op.failure-of.client** · MUST · ts — A client's refusal carries what `failureOf` read, so it reads as the node's own.

## wire

<a id="wire.http.operator-client"></a>
**wire.http.operator-client** · MUST · unchecked — `createClientTransportHttp` is also what the operator API's client sends with.

Why: so both hold to one rule.

## director-version

<a id="director-version.start-hash"></a>
**director-version.start-hash** · MAY · ts — A start may name a hash (`StartRequest.directorHash`, `start(ref, { hash })`) to begin on a version other than the current one.
