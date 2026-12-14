# Every role: intent

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [intent.pair](#intentpair)
- [intent.envelope-rejected](#intentenvelope-rejected)
- [intent.port-ops](#intentport-ops)
- [intent.port-names](#intentport-names)
- [intent.driven-only](#intentdriven-only)

## intent.pair

<a id="intent.pair"></a>
**intent.pair** · MUST · rows — Every port operation the executor requests is recorded as a pair:

```ts
type IntentEvent<P extends DrivenPortName, O extends OpName<P>> = Event & {
  kind: `intent.${P}.${O}`;
  data: { intentId: IntentId; input: PortIssued<P, O> };
};

type OutcomeEvent<P extends DrivenPortName, O extends OpName<P>> = Event & {
  kind: `outcome.${P}.${O}`;
  causationId: EventId; // the intent event
  data: { intentId: IntentId; result: PortResult<RecordedOutput<P, O>> };
};

type PortResult<T> = { ok: true; output: T } | { ok: false; error: Failure };
```

## intent.envelope-rejected

<a id="intent.envelope-rejected"></a>
**intent.envelope-rejected** · MUST · rows — `parseEvent` rejects a `outcome.secrets.seal` that carries an `envelope` and an `intent.isolation.deliver` that carries one.

Example `parse/refused.jsonl#an-isolation-deliver-holding-its-envelope`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "seq": 2,
    "id": "e2",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "x", "lease": 1 },
    "kind": "intent.isolation.deliver",
    "data": {
      "intentId": "i",
      "input": { "sidecarId": "sidecar-1", "envelope": "sealed", "name": "key" }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## intent.port-ops

<a id="intent.port-ops"></a>
**intent.port-ops** · MUST · unchecked — The `PortOps` table lists every `(port, op, issued, input, output, recorded, idempotent)`.

## intent.port-names

<a id="intent.port-names"></a>
**intent.port-names** · MUST · unchecked — `PortName` names all eleven ports; `DrivenPortName` names the six with intents and `OpName<P>` the ops of one.

## intent.driven-only

<a id="intent.driven-only"></a>
**intent.driven-only** · MUST · ts — Ports that are not driven by intents (log store, lease, inbox, crypto, blobs) have no intent kinds.
