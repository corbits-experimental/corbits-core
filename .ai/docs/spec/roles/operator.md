# Role: operator

Generated from the rule records. Do not edit. Protocol 0.49.1.

An operator deploys a node and keeps what no code can check for it.

## Contents

- [adapter](#adapter)
- [hub](#hub)
- [format](#format)
- [integrity](#integrity)

## adapter

<a id="adapter.blobs.outlives"></a>
**adapter.blobs.outlives** · MUST · unobservable — Beside a log that outlives the process, give a blob store that does too.

## hub

<a id="hub.erase.spill-all"></a>
**hub.erase.spill-all** · MAY · unchecked — A hub whose content must be erasable spills it all, `spill: { over: 0 }`; a run holding a value in its event rather than a blob should be deleted instead.

<a id="hub.auth.operator.calls"></a>
**hub.auth.operator.calls** · MAY · unchecked — An `operator` may call everything but `work.identity` ([op.identity.refused](node.md#op.identity.refused)), erases and deletes only with `erase: true` ([hub.erase.grant](hub.md#hub.erase.grant)), and calls no port when it is scoped ([hub.auth.scope.no-port](hub.md#hub.auth.scope.no-port)).

<a id="hub.auth.own-credential"></a>
**hub.auth.own-credential** · MAY · unchecked — Give each process its own credential for the lease to keep them apart.

<a id="hub.auth.authenticate.reason-public"></a>
**hub.auth.authenticate.reason-public** · MUST · unobservable — A reason reaches whoever made the call, so the hook says only what that caller may know.

<a id="hub.auth.authenticate.body"></a>
**hub.auth.authenticate.body** · MAY · unchecked — On the operator API, `authenticate` may read the request's body (from a clone), as a door that checks the signatures a start or an answer carries does ([party.door](node.md#party.door), [party.door.unknown-party](node.md#party.door.unknown-party)).

## format

<a id="format.upgrade-order"></a>
**format.upgrade-order** · MUST · unobservable — A deployment upgrades its readers and its hub before its writers.

Why: a store refuses the append of an event whose `v` it does not know (`r[log.append.well-formed.not-new-event]`).

## integrity

<a id="integrity.key.write-credentials"></a>
**integrity.key.write-credentials** · MUST · unobservable — Anything that holds the log store's write credentials can append past the door, so it is a node process and is held as the key is.
