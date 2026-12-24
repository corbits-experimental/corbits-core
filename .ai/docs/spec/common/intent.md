# Every role: intent

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [intent.pair](#intentpair)
- [intent.envelope-rejected](#intentenvelope-rejected)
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

## intent.driven-only

<a id="intent.driven-only"></a>
**intent.driven-only** · MUST · rows — Ports that are not driven by intents (log store, lease, inbox, crypto, blobs) have no intent kinds.

Example `modules/commands.jsonl#a-port-that-is-not-driven`:

```json
{
  "given": {
    "commands": [
      { "type": "issue", "port": "lease", "op": "acquire", "input": {} }
    ]
  },
  "answer": { "why": { "$text": ["lease.acquire"] } }
}
```
