# Every role: view

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [view.run-state](#viewrun-state)
- [view.fold](#viewfold)
- [view.state](#viewstate)
- [view.names](#viewnames)
- [view.status](#viewstatus)
- [view.steps](#viewsteps)
- [view.conversation](#viewconversation)
- [view.in-flight](#viewin-flight)
- [view.gates](#viewgates)
- [view.signals](#viewsignals)
- [view.timers](#viewtimers)
- [view.children](#viewchildren)
- [view.messages](#viewmessages)
- [view.isolation](#viewisolation)
- [view.tools](#viewtools)
- [view.usage](#viewusage)
- [view.head](#viewhead)
- [view.data](#viewdata)
- [view.order](#vieworder)

## view.run-state

<a id="view.run-state"></a>
**view.run-state** · MUST · rows — `runState` is the one fold every consumer reads a run with: a pure projection of the log with `init()`, an incremental `reduce(state, event)` and `fold(events, from?)`, giving `RunState`, what `Director.decide` receives.

Type: [`runState`](../../EXPORTS.md)

## view.fold

<a id="view.fold.continues"></a>
**view.fold.continues** · MUST · rows — `fold` continues `from`, a state already folded to some head, with the events after it (from `init()` without one).

<a id="view.fold.linear"></a>
**view.fold.linear** · MUST · unobservable — `fold` takes time linear in the events.

## view.state

<a id="view.state.holds"></a>
**view.state.holds** · MUST · rows

Type: [`RunState`](../../EXPORTS.md)

## view.names

<a id="view.names"></a>
**view.names** · MUST · rows

Type: [`VIEW_NAMES`](../../EXPORTS.md), [`ViewName`](../../EXPORTS.md)

Example `protocol/constants.jsonl#format-1`:

```json
{
  "given": {},
  "answer": {
    "format": 1,
    "maxDepth": 64,
    "maxEventBytes": 262144,
    "maxBlobBytes": 67108864,
    "spillOverBytes": 16384,
    "viewNames": [
      "status",
      "steps",
      "conversation",
      "inFlight",
      "gates",
      "signals",
      "timers",
      "children",
      "messages",
      "usage",
      "isolation",
      "tools"
    ],
    "headLength": "corbits-head-length"
  }
}
```

Why: so a node serves each without a list of its own.

## view.status

<a id="view.status.shape"></a>
**view.status.shape** · MUST · rows

Type: [`RunStatusView`](../../EXPORTS.md), [`RunStatus`](../../EXPORTS.md)

<a id="view.status.open-gates"></a>
**view.status.open-gates** · MUST · rows — `openGates` counts the gates open now.

Example `reads/fold.jsonl#open-gates-of-no-log`:

```json
{
  "given": { "run": { "events": [] }, "views": ["status"] },
  "answer": { "status": { "status": "pending", "openGates": 0 } }
}
```

Why: so a list of runs shows which wait on a person.

<a id="view.status.hashes"></a>
**view.status.hashes** · MUST · rows — `directorHash` is the latest `director.resolved`'s and `startHash` `run.started`'s, so a run is under the first or, before it, the second.

<a id="view.status.previous-hash"></a>
**view.status.previous-hash** · MUST · rows — `previousHash` is the `directorHash` held before the latest `director.resolved` that recorded another; there is none while the run has had one hash.

Why: a director that no longer fits its log can then say which version did.

<a id="view.status.cancel-requested"></a>
**view.status.cancel-requested** · MUST · rows — `cancelRequested` holds the `input.cancel` reason, origin and `principal`, never its `sigs` ([run.sigs.kernel.views](run.md#run.sigs.kernel.views)).

<a id="view.status.erased"></a>
**view.status.erased** · MUST · rows — `erased` is the `at` of a `values.erased` that erased the whole run.

## view.steps

<a id="view.steps.shape"></a>
**view.steps.shape** · MUST · rows — The `steps` view is keyed by step id.

Type: [`StepView`](../../EXPORTS.md), [`StepPhase`](../../EXPORTS.md)

<a id="view.steps.anew"></a>
**view.steps.anew** · MUST · rows — Each event of a step writes its view anew from its own data, keeping the step's `attempt` where the event names none, the `input` its `step.started` gave and, into `scheduled` and `pending`, the failure's `error`.

<a id="view.steps.settled-seq"></a>
**view.steps.settled-seq** · MUST · rows — The view of a step in a settled phase (`completed`, `failed`, `routed`, `cancelled`, `skipped`) holds `settledSeq`, the `seq` of the event that put it there; one scheduled for another attempt has none.

Why: a race is won by the step that settled first, and no other view says which did.

<a id="view.steps.error-dropped"></a>
**view.steps.error-dropped** · MUST · rows — `step.started`, `step.completed` and `step.failed` drop an earlier attempt's `error` (a `failed` step holds its own).

<a id="view.steps.timer-pending"></a>
**view.steps.timer-pending** · MUST · rows — The `input.timer` of a `scheduled` step's `timerId` makes it `pending`, and a `skipped` step's attempt is 0 ([step.skipped.view](step.md#step.skipped.view)).

## view.conversation

<a id="view.conversation"></a>
**view.conversation** · MUST · rows — The `conversation` view is `ConversationEntry = { seq, turn }` in order with `turn.compacted` applied ([conversation.compacted](conversation.md#conversation.compacted)).

<a id="view.conversation.summary-seq"></a>
**view.conversation.summary-seq** · MUST · rows — Summary turns take the compaction's `toSeq`.

## view.in-flight

<a id="view.in-flight"></a>
**view.in-flight** · MUST · rows — The `inFlight` view holds every intent event, whole, that has no outcome yet, in the order appended.

## view.gates

<a id="view.gates"></a>
**view.gates** · MUST · rows — The `gates` view holds a `GateView` per open gate, in the order opened: its `gate.opened` data and `openedAt`, that event's `at`.

## view.signals

<a id="view.signals.shape"></a>
**view.signals.shape** · MUST · rows — `awaited` holds `signal.awaited` data, `unmatched` `input.signal` data without its `inputId` and `sigs`, `observed` every signal id received.

Type: [`SignalsView`](../../EXPORTS.md)

<a id="view.signals.pair"></a>
**view.signals.pair** · MUST · rows — An await and a signal pair when their `signalName` and `correlationId` are equal, absent equal to absent, and the pair leaves both lists.

<a id="view.signals.earliest"></a>
**view.signals.earliest** · MUST · rows — A signal takes the earliest await it pairs with, an await the earliest unmatched signal.

<a id="view.signals.seen"></a>
**view.signals.seen** · MUST · rows — A signal id received before changes nothing.

<a id="view.signals.unmatched"></a>
**view.signals.unmatched** · MUST · rows — A signal that pairs with nothing waits in `unmatched`.

<a id="view.signals.misaddressed"></a>
**view.signals.misaddressed** · MUST · rows — A signal that pairs with nothing is dropped as misaddressed when an await under another name holds its `correlationId`.

## view.timers

<a id="view.timers.shape"></a>
**view.timers.shape** · MUST · rows — The `timers` view is a `TimerView` per timer, in the order set.

Type: [`TimerView`](../../EXPORTS.md)

<a id="view.timers.set-again"></a>
**view.timers.set-again** · MUST · rows — A timer set again moves to the end with its new `at`.

<a id="view.timers.cleared"></a>
**view.timers.cleared** · MUST · rows — `timer.cleared` removes the timer.

## view.children

<a id="view.children.shape"></a>
**view.children.shape** · MUST · rows — The `children` view is keyed by child run id, a `ChildView` per spawned child.

Type: [`ChildView`](../../EXPORTS.md)

<a id="view.children.holds"></a>
**view.children.holds** · MUST · rows — A `ChildView` holds its input ref, whether the parent asked it to stop and by which input ([view.children.cancel-input](#view.children.cancel-input)), from `input.childEnded` its terminal status, output ref, `error` and `usage` ([child.end.view](child.md#child.end.view)), and the seq of its `child.spawned`.

<a id="view.children.cancel-input"></a>
**view.children.cancel-input** · MUST · rows — `cancelInput` is the `input` of the first `child.cancelRequested` for the child, held until one without an `input` comes, after which there is none.

Why: a parent may ask gently and then cancel, and a cancel is the last word.

## view.messages

<a id="view.messages"></a>
**view.messages** · MUST · rows — The `messages` view holds each `message.sent` of the run, `{ messageId, to, message }`, in the order sent.

Type: [`MessagesView`](../../EXPORTS.md), [`SentMessage`](../../EXPORTS.md)

## view.isolation

<a id="view.isolation.shape"></a>
**view.isolation.shape** · MUST · rows — The `isolation` view is folded from `isolation.*` intents and outcomes alone.

Type: [`IsolationView`](../../EXPORTS.md), [`SidecarView`](../../EXPORTS.md)

<a id="view.isolation.start"></a>
**view.isolation.start** · MUST · rows — An ok `isolation.start` adds one `live`.

<a id="view.isolation.delivered"></a>
**view.isolation.delivered** · MUST · rows — `delivered` maps each name to the `envelopeHash` its latest ok `isolation.deliver` put there.

<a id="view.isolation.stopped"></a>
**view.isolation.stopped** · MUST · rows — An `intent.isolation.stop` makes a live one `stopped`.

Why: the stop is idempotent and re-issued on recovery.

<a id="view.isolation.lost"></a>
**view.isolation.lost** · MUST · rows — A `deliver` or `call` that fails `sidecar-lost` or `not-found` makes it `lost`.

## view.tools

<a id="view.tools"></a>
**view.tools** · MUST · rows — The `tools` view is `ToolsView`, the `ToolDefinition[]` the latest ok `outcome.tools.list` offered, or `null` before one.

Why: so a director that lists its tools once reads them from the state from then on.

<a id="view.tools.failed"></a>
**view.tools.failed** · MUST · rows — A failed listing leaves the `tools` view as it was.

## view.usage

<a id="view.usage.shape"></a>
**view.usage.shape** · MUST · rows

Type: [`UsageView`](../../EXPORTS.md)

<a id="view.usage.by-source"></a>
**view.usage.by-source** · MUST · rows — `bySource` is a `SourceUsage = { sourceId; model?; usage: TokenUsage }` per source and model, in the order each was first recorded, summing the `TokenUsage` of every `usage.recorded` it names.

<a id="view.usage.last"></a>
**view.usage.last** · MUST · rows — `last` is the latest `usage.recorded`'s usage and source.

<a id="view.usage.counts"></a>
**view.usage.counts** · MUST · rows — `inferences` counts ok `outcome.inference.complete`, `attempts` failed ones since the last ok one, and `assistantTurns` assistant `turn.appended`; compaction lowers none of them, nor `cycleTurns`.

<a id="view.usage.resting"></a>
**view.usage.resting** · MUST · rows — `resting` is whether the last `turn.appended` is an assistant turn without a `tool_call` block.

<a id="view.usage.cycle"></a>
**view.usage.cycle** · MUST · rows — `cycleTurns` counts assistant `turn.appended` since the cycle began: at the run's first ok `outcome.inference.complete`, and again at any input but `input.answer`, `input.timer`, `input.childEnded`, `input.cancel`, `input.refused` and a message with a `fromRunId` that arrives while `resting`.

Why: so a director bounds the turns one answer takes without bounding a conversation: turns carried in are not the run's own, a message mid-cycle continues it, and a run woken by its children's ends cannot loop unbounded.

## view.head

<a id="view.head"></a>
**view.head** · MUST · rows — Every event sets `head` to its seq.

## view.data

<a id="view.data.json"></a>
**view.data.json** · MUST · rows — A state compares as a JSON value: the order of an object's keys is not significant, an optional key that is absent is left out, never written `null`, and `inputIds`, `intentIds` and `signals.observed` are records of each id to `true`.

## view.order

<a id="view.order.list"></a>
**view.order.list** · MUST · rows — A list view (`conversation`, `inFlight`, `timers`, `isolation`, `usage.bySource`, `signals.awaited` and `unmatched`) is in the order its rule states.
