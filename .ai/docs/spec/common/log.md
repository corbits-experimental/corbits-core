# Every role: log

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [log.append](#logappend)

## log.append

<a id="log.append.only"></a>
**log.append.only** · MUST · unchecked — No event is ever updated or deleted.

<a id="log.append.compaction"></a>
**log.append.compaction** · MUST · ts — Compaction of a conversation is itself an event and hides nothing from the log.

<a id="log.append.bounded"></a>
**log.append.bounded** · MUST · rows — An event as stored is at most `MAX_EVENT_BYTES`, 262 144 bytes of the UTF-8 of its JCS.

Type: [`MAX_EVENT_BYTES`](../../EXPORTS.md)

<a id="log.append.single-writer"></a>
**log.append.single-writer** · MUST · rows — Only the lease holder appends: a node holds the lease for exactly `run.started`, through `startRun`, and the executor holding the run appends everything after it.

<a id="log.append.cause-batch.started-alone"></a>
**log.append.cause-batch.started-alone** · MUST · rows — The one cause appended on its own is `run.started`.

<a id="log.append.verdict"></a>
**log.append.verdict** · MUST · types — `appendVerdict(state, req)` is the precedence of [log.append.answers](../roles/log-store.md#log.append.answers) as a function, for a request that passed `parseAppendRequest`: it returns the `AppendResult` to answer or `"write"` (write the events, none for a fencing append, and make the request's lease current).

Type: [`appendVerdict`](../../EXPORTS.md)

<a id="log.append.verdict.state"></a>
**log.append.verdict.state** · MUST · unchecked — `appendVerdict` is given `{ placed: ReadonlyMap<string, number>; head: number; current: number | undefined }`: the seq of each of the request's event ids already in the log, the head, and the greatest lease accepted.

<a id="log.append.no-secrets"></a>
**log.append.no-secrets** · MUST · unchecked — The log carries credential handles, grant ids, public keys, envelope hashes and sidecar ids.
