# Every role: integrity

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [integrity.optional](#integrityoptional)
- [integrity.scheme](#integrityscheme)
- [integrity.tag](#integritytag)
- [integrity.proof](#integrityproof)
- [integrity.covers](#integritycovers)
- [integrity.seals](#integrityseals)
- [integrity.key](#integritykey)
- [integrity.verify](#integrityverify)
- [integrity.limits](#integritylimits)

## integrity.optional

<a id="integrity.optional"></a>
**integrity.optional** · MAY · unchecked — A log may carry evidence that it was not changed after it was written.

<a id="integrity.optional.fields"></a>
**integrity.optional.fields** · MUST · rows — The integrity envelope fields are optional, and a log without them is a valid log.

Example `parse/valid.jsonl#an-event-with-no-prev-and-no-proof`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": "accepted"
}
```

## integrity.scheme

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

<a id="integrity.scheme.seal-prev"></a>
**integrity.scheme.seal-prev** · MUST · rows — `seal` gives each of `events`, appended after `head` (undefined for a run's first append), its `prev`, the scheme's link to the event before it.

<a id="integrity.scheme.seal-proof"></a>
**integrity.scheme.seal-proof** · MUST · ts — When the scheme signs, `seal` gives each of `events` its `proof`: `key` names the key that vouches for the event, the node's ([integrity.key.one](../roles/node.md#integrity.key.one)), and `sig` is what the scheme needs to show it, which Core never reads.

Why: `sig` is what the scheme needs to show the proof holds, which Core never reads; the key is the node's ([integrity.key.one](../roles/node.md#integrity.key.one)).

<a id="integrity.scheme.seal-keeps"></a>
**integrity.scheme.seal-keeps** · MUST · rows — `seal` keeps everything else of each event as given.

<a id="integrity.scheme.verify"></a>
**integrity.scheme.verify** · MUST · rows — `verify` says whether `events` continue from `head`: every `prev`, and every `proof` one carries, with the key whose proof holds on each.

<a id="integrity.scheme.per-event"></a>
**integrity.scheme.per-event** · MUST · ts — Every event is signed, not a batch.

Why: so a verifier needs no notion of where a batch ended.

## integrity.tag

<a id="integrity.tag.prev"></a>
**integrity.tag.prev** · MUST · rows — A `prev` is tagged with its scheme's `id`, `<id>-<value>` (`sha256-<hex>`).

<a id="integrity.tag.key"></a>
**integrity.tag.key** · MUST · ts — A proof's `key` is tagged with its algorithm (`ed25519-<base64>`).

## integrity.proof

<a id="integrity.proof.own-schema"></a>
**integrity.proof.own-schema** · MUST · types

Type: [`Proof`](../../EXPORTS.md)

Why: it serves anything a key vouches for: an event here, and an input or a message outside the log (`examples/11-integrity/02-signed-inputs.ts`).

<a id="integrity.proof.says"></a>
**integrity.proof.says** · MUST · unchecked — A proof whose `key` is a node's says: this node's door admitted this event, after the prefix its chain names, from the credential `actor.executorId` names, holding the lease `actor.lease` names.

<a id="integrity.proof.says-not"></a>
**integrity.proof.says-not** · MUST · unchecked — A proof says nothing a door does not check: that the director decided well, or that an executor ran the code it claims to.

## integrity.covers

<a id="integrity.covers.content"></a>
**integrity.covers.content** · MUST · rows — `chainContent(event)` is what every scheme covers: the event but `seq` and `proof`.

<a id="integrity.covers.format"></a>
**integrity.covers.format** · MUST · ts — An event's format `v` is covered.

Why: so no one changes what a reader takes the event for.

<a id="integrity.covers.run-id"></a>
**integrity.covers.run-id** · MUST · rows — An event's `runId` is covered, so a chain says in which run each event was written: a prefix of one run's log replayed under another run id does not verify.

<a id="integrity.covers.seq"></a>
**integrity.covers.seq** · MUST · ts — `seq` is the store's, and the writer seals before it appends.

<a id="integrity.covers.order"></a>
**integrity.covers.order** · MUST · rows — The chain fixes the order in place of `seq`, since a log verified from seq 1 starts at the scheme's fixed first link and each event names the one before it.

Why: a log verified from seq 1 starts at the scheme's fixed first link and each event names the one before it, so the chain fixes the order in place of `seq`.

<a id="integrity.covers.proof"></a>
**integrity.covers.proof** · MUST · ts — `proof` signs the rest of its event, all but `seq` and `proof`.

<a id="integrity.covers.sigs"></a>
**integrity.covers.sigs** · MUST · ts — `sigs` is data like any other, so the chain covers it; no scheme reads it.

## integrity.seals

<a id="integrity.seals.bare"></a>
**integrity.seals.bare** · MUST · ts — A writer, an executor in a worker or the node's own code, sends its events bare: no `prev`, no `proof`.

## integrity.key

<a id="integrity.key.worker-none"></a>
**integrity.key.worker-none** · MUST · ts — A worker or an executor is given no scheme and no key.

## integrity.verify

<a id="integrity.verify.signature"></a>
**integrity.verify.signature** · MUST · types

Type: [`verifyLog`](../../EXPORTS.md), [`VerifyLogOptions`](../../EXPORTS.md), [`LogVerdict`](../../EXPORTS.md)

<a id="integrity.verify.scheme"></a>
**integrity.verify.scheme** · MUST · rows — `verifyLog` checks a whole log from seq 1 with the scheme its first `prev` names among `schemes`.

<a id="integrity.verify.trusted"></a>
**integrity.verify.trusted** · MUST · rows — Given `trusted`, `verifyLog` checks that one of those keys signed every event.

<a id="integrity.verify.refused"></a>
**integrity.verify.refused** · MUST · rows — `verifyLog` refuses a log that is not chained, chained under a scheme not given, or out of order, and names the first bad seq; `reason` begins `seq <n>:`.

Example `integrity/verify-log.jsonl#an-empty-log`:

```json
{
  "given": { "schemes": ["fnv1a64"], "events": [] },
  "answer": { "ok": false, "seq": 0 }
}
```

<a id="integrity.verify.as-stored"></a>
**integrity.verify.as-stored** · MUST · ts — A chain covers events as stored, so `verifyLog` refuses an event that holds a value its `blobs` names (`it holds a value its blobs name: verify a log as stored, then fill it`).

Why: a chain covers events as stored.

<a id="integrity.verify.signers"></a>
**integrity.verify.signers** · MUST · rows — `signers[i]` is the key whose proof holds on seq `i + 1`.

## integrity.limits

<a id="integrity.limits.last-edit"></a>
**integrity.limits.last-edit** · MUST · rows — A link is in the event after the one it covers, so with no proofs an edit of the last event shows nowhere.

<a id="integrity.limits.truncation"></a>
**integrity.limits.truncation** · MUST · rows — Dropping events from the end of a log leaves a shorter valid chain, signed or not.

<a id="integrity.limits.compaction"></a>
**integrity.limits.compaction** · MUST · ts — Compaction rewrites no event, so it leaves the chain as it is; anything that rewrote events would break it.

Why: compaction rewrites no event; anything that rewrote one would break the chain.
