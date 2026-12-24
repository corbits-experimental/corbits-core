# Role: director

Generated from the rule records. Do not edit. Protocol 0.49.0.

A director is the decision function a run executes: given the state and a cause, it answers commands and never touches a port.

## Contents

- [sidecar](#sidecar)
- [blob](#blob)
- [child](#child)
- [director-version](#director-version)
- [director](#director)
- [ending](#ending)
- [gate](#gate)
- [input](#input)
- [step](#step)
- [timer](#timer)

## sidecar

<a id="sidecar.director.flow"></a>
**sidecar.director.flow** · MUST · rows — A director that needs a credential names it, has it sealed for the sidecar and delivered under a name, and issues its tool calls as `isolation.call`.

## blob

<a id="blob.bytes.director-descriptors"></a>
**blob.bytes.director-descriptors** · MUST · unobservable — A director sees only descriptors.

## child

<a id="child.end.cause"></a>
**child.end.cause** · MUST · rows — Like any input, `input.childEnded` is a cause the parent's director decides on: a parent waiting on a child waits on nothing else, and reads the end from its cause or from the view.

## director-version

<a id="director-version.parked.cleared"></a>
**director-version.parked.cleared** · MUST · rows — When the run goes on or is parked again, its director clears each gate, whatever its id, that parked it ([director-version.parked](../common/director-version.md#director-version.parked)) under the hash the cause found, not the one the decision records. The new gate holds the same `wentOnHash`.

Why: nobody else clears it, and it would wait for a person until the run ends. The run never went on under the code that parked it, so only that hash says what it fits.

## director

<a id="director.started.at"></a>
**director.started.at** · MUST · rows — The `started` cause carries no event; its `at`, the `run.started` event's, is its "now".

<a id="director.cause.no-recovered"></a>
**director.cause.no-recovered** · MUST · unobservable — There is no `recovered` cause.

<a id="director.cause.outcome-intent"></a>
**director.cause.outcome-intent** · MUST · rows — `outcome` carries the intent it answers.

Why: so a director never has to remember what it asked for.

<a id="director.intent-id.named"></a>
**director.intent-id.named** · MAY · unchecked — A director may name the `intentId` it issues.

<a id="director.decide.pure"></a>
**director.decide.pure** · MUST · unobservable — `decide` is pure: same `state` and `cause` give the same commands.

<a id="director.decide.no-ports"></a>
**director.decide.no-ports** · MUST · unobservable — `decide` must not call ports.

<a id="director.tools.carry-more"></a>
**director.tools.carry-more** · MAY · unchecked — An element of `tools` may carry more than its definition (an SDK passes the tool objects it was given unchanged, handlers included).

<a id="director.unheld.named"></a>
**director.unheld.named** · MAY · rows — A run may also start a child it does not hold, named in `child.spawned` only by its ref, a hash when the parent pins one, and its pool.

<a id="director.unheld.not-listed"></a>
**director.unheld.not-listed** · MUST · rows — A child its parent does not hold is in no `directors`.

<a id="director.conversation.issued"></a>
**director.conversation.issued** · MAY · unchecked — A director issues the whole conversation by its length, a summary request part of it and the request turn, and a director that keeps no conversation issues `turns` alone.

## ending

<a id="ending.in-flight"></a>
**ending.in-flight** · MAY · rows — A terminal event may be appended while intents are in flight.

<a id="ending.sidecars.director-free"></a>
**ending.sidecars.director-free** · MUST · rows — A director never has to stop a sidecar to end.

## gate

<a id="gate.approval"></a>
**gate.approval** · MUST · rows — An **approval** gate asks whether a call may run: it is answered with a `decision`, and `approved` lets `call` run while `denied` refuses it.

<a id="gate.answer"></a>
**gate.answer** · MUST · rows — An **answer** gate waits for the result of a call or step: its answer's `content` becomes that result.

<a id="gate.step-alone"></a>
**gate.step-alone** · MAY · unchecked — A gate may hold a step with no `call` (`stepId` alone).

<a id="gate.opened"></a>
**gate.opened** · MUST · rows — A director opens a gate with `gate.opened`, naming the `call` it holds back (a `ToolCall`), or the `stepId` it holds, both, or neither (it holds something of its own, such as an agent's next request), and a `request`.

Example `parse/valid.jsonl#a-gate-on-a-call`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:00.000Z",
    "causationId": "e1",
    "actor": { "executorId": "a", "lease": 1 },
    "kind": "gate.opened",
    "data": {
      "gateId": "g",
      "type": "approval",
      "request": "May it?",
      "call": { "id": "c", "name": "t", "arguments": {} }
    }
  },
  "answer": "accepted"
}
```

<a id="gate.parked"></a>
**gate.parked** · MUST · rows — The gate a director parks a run at, whose log its code does not fit, holds `parked: { directorHash, wentOnHash }`: the hash the run is under, and the one it last went on under, the same where there is no other.

Example `parse/valid.jsonl#a-gate-of-a-parked-run`:

```json
{
  "given": {
    "v": 1,
    "runId": "r",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:00.000Z",
    "causationId": "e1",
    "actor": { "executorId": "a", "lease": 1 },
    "kind": "gate.opened",
    "data": {
      "gateId": "g",
      "type": "approval",
      "request": "May it?",
      "parked": { "directorHash": "h2", "wentOnHash": "h1" }
    }
  },
  "answer": "accepted"
}
```

Why: a node gives the run back to the version it fits ([exec.resolve](executor.md#exec.resolve)). That is not `previousHash` ([view.status.previous-hash](../common/view.md#view.status.previous-hash)), which after two versions that did not fit is the first of the two.

<a id="gate.pending"></a>
**gate.pending** · MUST · rows — A tool that needs an outside answer says so by returning a pending result (`ToolResult.pending`); the director then opens an `answer` gate for that call whose `request` is the pending result's `request`.

Why: the tool checks and reshapes what the person sees before they see it.

<a id="gate.stops-waiting"></a>
**gate.stops-waiting** · MUST · rows — A director that stops waiting clears the gate.

<a id="gate.cleared"></a>
**gate.cleared** · MUST · rows — The director decides on the answer and clears the gate with `gate.cleared`.

## input

<a id="input.cancel.appends"></a>
**input.cancel.appends** · MAY · unchecked — The decision on `input.cancel` may append decisions: a `cancel.propagated` with no `by` for each running step and a `child.cancelRequested` for each live child.

## step

<a id="step.one-batch"></a>
**step.one-batch** · MUST · rows — A step whose director decides its answer itself (a workflow's `compute`) appends `step.started` and then `step.completed` or `step.failed` in the batch that starts it, with no intent between them.

<a id="step.skipped.without-by"></a>
**step.skipped.without-by** · MUST · rows — Without `by`, the step's director decided so (a workflow's `when` read false).

<a id="step.skipped.by"></a>
**step.skipped.by** · MUST · rows — With `by`, the step will not run because of `by`, a step that has settled and whose phase says why:

| with `by`, the step will not run because of `by`, a step that has settled and whose phase says why                      | so                       |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| one it reads or runs after that was skipped or routed its failure elsewhere, or completed when this one reads its error | it has nothing to run on |
| one that would route its failure here and completed instead                                                             |                          |
| a racer that settled, completed or failed, before this racer of the same race started                                   |                          |

<a id="step.takes-input"></a>
**step.takes-input** · MUST · rows — A step that takes an input (a workflow's `receive`) names it as `step.completed.inputId`, its data the step's output.

## timer

<a id="timer.in-log"></a>
**timer.in-log** · MUST · rows — A director sets a timer with `timer.set` and drops it with `timer.cleared`; there is no timer port.

<a id="timer.deadline"></a>
**timer.deadline** · MUST · rows — A deadline (on a gate, an awaited signal, a step) is a timer the director decides on when it fires.
