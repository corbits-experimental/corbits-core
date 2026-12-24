# Every role: gate

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [gate.type](#gatetype)
- [gate.parked](#gateparked)
- [gate.request](#gaterequest)
- [gate.reason-expires](#gatereason-expires)
- [gate.answered-by](#gateanswered-by)
- [gate.result-content](#gateresult-content)
- [gate.stays-open](#gatestays-open)
- [gate.ref](#gateref)

## gate.type

<a id="gate.type"></a>
**gate.type** · MUST · rows — `GateType = "approval" | "answer"`.

## gate.parked

<a id="gate.parked.shape"></a>
**gate.parked.shape** · MUST · rows — `parked` is closed and always holds both hashes, neither empty. Neither is a value ([value.positions](value.md#value.positions)), so none is spilled or erased.

Example `erasure/positions.jsonl#the-hashes-a-gate-is-parked-by-are-no-values`:

```json
{
  "given": {
    "kind": "gate.opened",
    "data": {
      "gateId": "g",
      "type": "approval",
      "request": "May it?",
      "parked": { "directorHash": "h2", "wentOnHash": "h1" }
    }
  },
  "answer": ["/request", "/call/arguments"]
}
```

## gate.request

<a id="gate.request"></a>
**gate.request** · MUST · unobservable — A gate's `request` is what the person answering sees, any JSON value, shaped by whatever opened the gate and never read by the protocol.

## gate.reason-expires

<a id="gate.reason-expires"></a>
**gate.reason-expires** · MUST · rows — `reason` says why the gate was opened (an access port's reason for asking) and `expiresAt` until when its opener means to wait; the protocol reads neither.

## gate.answered-by

<a id="gate.answered-by"></a>
**gate.answered-by** · MUST · rows — A gate is answered by the input `input.answer`, carrying the `gateId` and a `GateAnswer`:

```ts
type GateAnswer = {
  decision?: "approved" | "denied"; // answers an approval gate
  content?: ResultContent; // answers an answer gate: the call's or step's result
  reason?: string; // why, in the answerer's words
  principal?: string; // who answered: a principal id
  sigs?: Sigs; // what `principal` signed ("Signatures")
};
```

Example `parse/wire-shapes.jsonl#gate-answer-whole`:

```json
{
  "given": {
    "shape": "GateAnswer",
    "value": {
      "decision": "approved",
      "content": "r",
      "reason": "w",
      "principal": "p",
      "sigs": [{ "key": "ed25519-k", "sig": "s" }]
    }
  },
  "answer": "accepted"
}
```

## gate.result-content

<a id="gate.result-content"></a>
**gate.result-content** · MUST · rows — The blocks are those a `tool_result` block holds: text, image, audio, video, document.

Type: [`ResultContent`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#result-content-least`:

```json
{ "given": { "shape": "ResultContent", "value": "hi" }, "answer": "accepted" }
```

Why: an attachment in an answer reaches the model as a media block, not as text.

## gate.stays-open

<a id="gate.stays-open"></a>
**gate.stays-open** · MUST · rows — A gate the director does not clear stays open for another answer.

## gate.ref

<a id="gate.ref"></a>
**gate.ref** · MUST · rows

Type: [`GateRef`](../../EXPORTS.md)
