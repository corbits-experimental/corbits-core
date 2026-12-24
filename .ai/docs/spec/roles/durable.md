# Role: durable

Generated from the rule records. Do not edit. Protocol 0.49.0.

A durable function is a workflow written as ordinary code and run again against its run's log in every decision.

## Contents

- [Procedures](#procedures)
  - [durable.writes](#durable.writes)
- [durable](#durable)

## Procedures

| procedure                         | what it does                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------ |
| [durable.writes](#durable.writes) | A decision writes these in this order, each where there is something to write: |

### durable.writes

<a id="durable.writes"></a>
**durable.writes** · MUST · rows — A decision writes these in this order, each where there is something to write:

1. Where a stop or denial ends the function, `gate.cleared` for each gate, then `durable-stop`.

   <a id="durable.stop.step"></a>
   **durable.stop.step** · MUST · rows — A stop is taken as the step `durable-stop`, whose record is `{ stop: {} }` and which completes at once with the input's data and its `inputId`; the open steps are let go by it, and a parked run's gate is cleared first.

   Why: a step is let go by a cancel or by a step that settled.

2. What the cause means for the steps: `usage.recorded`, what settles, begins again or is kept, then awaited undos begun.

3. `gate.cleared` for another director's gate, then for that of the last park of a run tried again.

   <a id="durable.changed.workflow"></a>
   **durable.changed.workflow** · MUST · rows — A function clears another gate than its last park's that parks the run as the cause comes ([director-version.parked](../common/director-version.md#director-version.parked)), whatever its id, once the cause is booked. A denial there is one at its own ([durable.changed.denied](#durable.changed.denied)).

   Why: another director left it, a workflow document for one, and its answers mean nothing to a function. Nobody else would clear it, and it would stand in the list of what waits for a person until the run ends.

   <a id="durable.changed.tried"></a>
   **durable.changed.tried** · MUST · rows — A parked run's function is tried again when the gate of its last park is approved, and at any cause, an answer there too, once the run's director hash is not the one it was parked under.

   Why: code deployed under another hash is tried without a person, and code put right under the same hash waits for one.

4. What the function does, wait by wait, or that it no longer fits.

   <a id="durable.step.begins"></a>
   **durable.step.begins** · MUST · rows — Each time the function comes to wait, or ends, what it did since it last was handed a step is recorded: first the steps it let go, then those it began, each in the order begun.

   <a id="durable.changed.parks"></a>
   **durable.changed.parks** · MUST · rows — A misfit parks the run: `durable:parked { problem: { why, step? }, seen, directorHash, was? }` is recorded after what the cause means for the steps, and nothing the function asked for is begun.

5. Where the function ended, each open step let go, `durable:ended` unless it returned, a `quiet-` timer for each child stopped.

   <a id="durable.ended"></a>
   **durable.ended** · MUST · rows — A function that failed, was stopped or was denied is over: its open steps are let go in the order of [durable.read.waiting](#durable.read.waiting), an undo at work excepted ([durable.undo.asked.over](#durable.undo.asked.over)), `durable:ended { error }` is recorded, and it is never run again.

   Why: from here the log alone says what is left to do, whatever the code now is.

   <a id="durable.stop.children"></a>
   **durable.stop.children** · MUST · rows — A child let go because the function failed, was stopped or was denied is asked to stop: its `child.cancelRequested` has the `input` `{ kind: "input.durable:stop", data: { reason } }`. Any other child let go is cancelled, with no `input`.

   Why: a child that is a durable function then undoes what it did, and any other is cancelled ([child.owed.input](node.md#child.owed.input)).

6. The undo whose turn it is, begun, or the end of the run.

## durable

<a id="durable.run"></a>
**durable.run** · MUST · rows — A run is a durable function's when its latest `director.resolved` declares the module `durable`, and nothing else marks one: a workflow kept as a document declares no such module.

Why: both kinds write `step.started`, so a reader that went by the steps would take one for the other.

<a id="durable.version"></a>
**durable.version** · MUST · rows — This is version 1 of the module `durable`.

<a id="durable.version.whole"></a>
**durable.version.whole** · MUST · unobservable — The module's version names this whole format: its events and input, the step records, the ids, the gates and the order of what is written. One that would misread a log takes the next.

<a id="durable.version.unknown"></a>
**durable.version.unknown** · MUST · rows — A reader that does not read a version the run has declared, the latest or one before it, answers `module-version` and says nothing else of the run as a durable function's; an executor refuses the run ([module-version.refused](executor.md#module-version.refused)).

Why: what the earlier version wrote is still in the log.

<a id="durable.input"></a>
**durable.input** · MUST · rows — The function is given the `payload` of the run's trigger, and in a run a parent started ([child.owed.start](node.md#child.owed.start)) the value the parent gave as `input`.

<a id="durable.runs"></a>
**durable.runs** · MUST · rows — At every cause, news or none, a decision writes what the function writes when run from its start against the log. It runs none that is over ([durable.ended](#durable.ended)), none at a cancel, and no parked one not tried ([durable.changed.tried](#durable.changed.tried)).

Why: code that no longer fits its log is then seen at the first cause it hears, by every engine alike. A function that does not do the same at every run is outside this promise.

<a id="durable.runs.kept"></a>
**durable.runs.kept** · MAY · unchecked — An engine may run the function on from where it stood where it made the run's last decision itself, in this process and director hash, and only its events and this cause were appended since; not in a parked run.

Why: what is written is the same ([durable.runs](#durable.runs)), and a run of many steps is then not run again whole at each of them.

<a id="durable.returns"></a>
**durable.returns** · MUST · rows — When the function returns, every step still open is let go, in the order of [durable.read.waiting](#durable.read.waiting), and the run completes with its value; nothing is undone.

Why: a function that returned has accepted what it did.

<a id="durable.fails"></a>
**durable.fails** · MUST · rows — A step that failed gives the function its error by the language's own means, and one the function handles ends nothing.

<a id="durable.fails.unhandled"></a>
**durable.fails.unhandled** · MUST · rows — An error the function does not handle, or one of its own, ends it ([durable.ended](#durable.ended)). One that holds no code has the code `threw`, and what else it holds is kept.

<a id="durable.fails.node-codes"></a>
**durable.fails.node-codes** · MUST · rows — A function that ends with a code only a node may write (`unserved-after-start`, `schedule-to-start-exceeded`) ends with `child-failed` in its place, in `durable:ended` and `run.failed`, all else kept; `step.failed` keeps the node's code.

Why: a child the node failed so gives its parent that code, and a `run.failed` an executor writes with it is refused.

<a id="durable.messages"></a>
**durable.messages** · MUST · rows — The words of a message an engine makes are its own and bind nothing: only codes do. A message that is another's, a tool's, a child's or the function's own, is passed on as it came.

<a id="durable.step.record"></a>
**durable.step.record** · MUST · rows — A step is begun by `step.started`, whose `input` is the step's record as an inline `json:` ref: `n`, one key of [durable.step.asks](#durable.step.asks), and `retry`, `timeoutMs`, `idempotent` and `undo` where it has them. An engine supplies none for what is absent.

Why: the log alone then says what happens next, whichever engine reads it: an SDK writes out the defaults it gives.

<a id="durable.step.numbers"></a>
**durable.step.numbers** · MUST · rows — A number in a record, or in anything a step sends or gives, is written and compared as the IEEE 754 double nearest to it, as RFC 8785 writes one.

Why: a log is read by every language, and one that kept more digits would find changed code in its own record.

<a id="durable.step.n"></a>
**durable.step.n** · MUST · rows — `n` is the step's place among the steps the run's function has recorded, from 1; the order begun is the order of `n`.

Why: the steps view is keyed and carries no order ([view.order.keyed](reader.md#view.order.keyed)).

<a id="durable.step.asks"></a>
**durable.step.asks** · MUST · rows

| The step  | The key                                                    | What it does, and gives                                                                                                                                                                                                                                                                                                                                                                                                                         | example                                                                      |
| --------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `call`    | `call { tool, with }`                                      | issues `tools.run` with `with` as the arguments and no grants; gives the result's `content`, or fails with the first of these the result has: its `error`; `tool-error` for `isError`, its message `textOf` the content ([readers.text-of.blocks](../common/readers.md#readers.text-of.blocks), [readers.text-of.result](../common/readers.md#readers.text-of.result)); `pending` for `pending`                                                 | `durable/steps.jsonl#one-step-at-a-time-writes-only-the-kernels-events`      |
| `op`      | `op { module, op, with }`                                  | issues the module's op under the key `<runId>/call-<step>`, the same at every attempt; gives its output                                                                                                                                                                                                                                                                                                                                         | `durable/steps.jsonl#an-op-keeps-its-key-at-every-attempt`                   |
| `child`   | `child { director, hash?, with }`                          | appends `child.spawned` for the run id [child.run-id](sdk.md#child.run-id) gives; gives the child's output, or fails with its error, or with `child-<status>` where it ended with none                                                                                                                                                                                                                                                          | `durable/steps.jsonl#a-child-gives-its-output-or-its-failure`                |
| `prompt`  | `prompt { source, instructions, about }`                   | issues `inference.complete` with `source`, `instructions` as the option `systemPrompt`, no tools and `about` as one user turn at the cause's `at`; records `usage.recorded`, however late, for the source that `served` it, else for `source`; gives `textOf` the turn ([readers.text-of.blocks](../common/readers.md#readers.text-of.blocks)), or fails with the code `refused` and that text where the turn holds a refusal or a safety block | `durable/steps.jsonl#a-prompt-asks-a-model-once`                             |
| `gate`    | `gate { type, request? }`                                  | opens the gate whose id is the step's, its `expiresAt` the time of the step's timeout where it has one; gives the whole answer, a denial too, whichever attempt had the gate open: an answer is for the step                                                                                                                                                                                                                                    | `durable/steps.jsonl#a-gate-is-named-by-its-step`                            |
| `signal`  | `signal { name, of? }`                                     | awaits the signal `name` with the correlation id `of`; gives its payload                                                                                                                                                                                                                                                                                                                                                                        | `durable/inputs.jsonl#signals-pair-as-the-kernel-pairs-them`                 |
| `message` | `message {}`                                               | takes the first `input.message` no step has taken, and until one comes awaits a signal named `input.message`, abandoned once the step settles; gives its `content`, else its `payload`                                                                                                                                                                                                                                                          | `durable/inputs.jsonl#an-early-message-is-kept`                              |
| `input`   | `input { kind }`                                           | takes the first module input of that kind (`input.payments:receipt`) no step has taken, and until one comes awaits a signal of that very name, abandoned once the step settles; gives its `data`                                                                                                                                                                                                                                                | `durable/inputs.jsonl#a-modules-input-is-received`                           |
| `sleep`   | `sleep { ms }`                                             | sets the timer `sleep-<step>` so long after the cause; gives null when it fires                                                                                                                                                                                                                                                                                                                                                                 | `durable/steps.jsonl#a-sleep-ends-at-its-timer`                              |
| `until`   | `until { at }`                                             | sets the timer `sleep-<step>` at that time, written as asked; gives null when it fires                                                                                                                                                                                                                                                                                                                                                          | `durable/steps.jsonl#a-sleep-ends-at-its-timer`                              |
| `now`     | `now {}`                                                   | gives the `at` of the event that caused the decision                                                                                                                                                                                                                                                                                                                                                                                            | `durable/steps.jsonl#the-time-is-a-step`                                     |
| `undo`    | `undo { step }`, with no other key of this table beside it | has the undo of a step the function no longer waits for made and awaits it ([durable.undo.asked](#durable.undo.asked)); gives its output, or null where none is owed                                                                                                                                                                                                                                                                            | `durable/undo.jsonl#a-racer-that-lost-is-undone-before-the-function-goes-on` |

<a id="durable.undo.asked"></a>
**durable.undo.asked** · MUST · rows — Each attempt of an `undo { step }` of a step `s` does the first of these that applies:

| #   | The case   | When                                                          | What the attempt does                                                                                                                                                                                                    | example                                                                      |
| --- | ---------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1   | `settled`  | `undo-s` has completed, or failed for good                    | settles in that decision as [durable.step.at-once](#durable.step.at-once) has it, with the output or the error of `undo-s`                                                                                               | `durable/undo.jsonl#two-that-await-one-undo-have-one`                        |
| 2   | `at-work`  | `undo-s` has begun                                            | waits for it                                                                                                                                                                                                             | `durable/undo.jsonl#two-that-await-one-undo-have-one`                        |
| 3   | `not-owed` | `s` is owed no undo ([durable.undo.owed](#durable.undo.owed)) | settles in that decision as [durable.step.at-once](#durable.step.at-once) has it, with null                                                                                                                              | `durable/undo.jsonl#an-undo-nobody-owes-is-null-at-once`                     |
| 4   | `owed`     | otherwise                                                     | begins `undo-s` ([durable.undo.step](#durable.undo.step)) once it waits no longer ([durable.undo.waits](#durable.undo.waits)), after its own `step.started` and timer or while a later cause is booked, and waits for it | `durable/undo.jsonl#a-racer-that-lost-is-undone-before-the-function-goes-on` |

Why: a function that goes on after a race or a failure may need the effect gone before its next step.

<a id="durable.undo.asked.settles"></a>
**durable.undo.asked.settles** · MUST · rows — When `undo-s` completes or fails for good, each `undo` step at work on an attempt that awaits it settles right after it, in the order begun, with its output or its error and no `inputId`.

<a id="durable.undo.asked.erased"></a>
**durable.undo.asked.erased** · MUST · rows — An `undo` step that would settle with an output of `undo-s` since erased fails with the code `unread`, which the function may handle.

Why: what the undo gave is there no more, and an empty text or null in its place would pass for it.

<a id="durable.undo.asked.begins"></a>
**durable.undo.asked.begins** · MUST · rows — While a cause is booked, last, each undo a step at work awaits that may now begin is begun, in the order of those steps, parked or not.

<a id="durable.undo.asked.given-up"></a>
**durable.undo.asked.given-up** · MUST · rows — An `undo` step that times out or is let go leaves an `undo-s` already begun at work. One not begun is not begun for it, and the timer `quiet-s` is cleared unless another `undo` step at work awaits it.

Why: an undo half made helps nobody, and one no longer asked for is again the engine's to make or not.

<a id="durable.undo.asked.over"></a>
**durable.undo.asked.over** · MUST · rows — A function that fails, is stopped or is denied lets go of no `undo-s` at work that can be read ([durable.let-go.unread.over](#durable.let-go.unread.over)), and the undos owed wait for it. One that returns, or a cancel, lets go of it too.

<a id="durable.undo.asked.once"></a>
**durable.undo.asked.once** · MUST · rows — An undo the function awaited is made once: one that completed is not made again when the function later fails, and one that failed for good is named by [durable.undo.failed](#durable.undo.failed), though the function handled its error.

<a id="durable.step.output"></a>
**durable.step.output** · MUST · rows — A step that gives something completes with it as an inline `json:` ref, null where there is nothing.

<a id="durable.step.output.input-id"></a>
**durable.step.output.input-id** · MUST · rows — A step that took a message, a module's input or a gate's answer names it as `inputId` ([step.takes-input](director.md#step.takes-input)), and one that took a signal names none.

Why: an early signal is held by its signal id alone, so the log could not always say.

<a id="durable.step.ids"></a>
**durable.step.ids** · MUST · rows — The ids made of step `s` at attempt `k`: the call `s-k`, the timers `timeout-s-k`, `retry-s-k` (the next attempt), `sleep-s` and `quiet-s`, the gate `s`, the child's run ([child.run-id](sdk.md#child.run-id)), the step `undo-s`. Only that last is parsed: it undoes `s`.

<a id="durable.step.name"></a>
**durable.step.name** · MUST · rows — A name is the step's id when it matches `[A-Za-z][A-Za-z0-9_-]{0,79}` and begins with neither `undo-` nor `durable-`.

Example `durable/names.jsonl#a-plain-name-is-the-id`:

```json
{ "given": { "name": "part-2-1" }, "answer": { "id": "part-2-1" } }
```

Why: those two prefixes are this format's and `_` is the node's; eighty characters leave room for the ids made of it.

<a id="durable.step.name.fitted"></a>
**durable.step.name.fitted** · MUST · rows — Any other name gives `x-`, its first 61 characters (code points) with `_` for each outside `[A-Za-z0-9_-]`, `_`, and the 16 hex digits of the FNV-1a 64 of its UTF-8, a surrogate that has no pair counted as U+FFFD.

Example `durable/names.jsonl#a-url-is-made-an-id`:

```json
{
  "given": { "name": "https://a.example/x?y=1" },
  "answer": { "id": "x-https___a_example_x_y_1_5e2c6e50ffd7d3c4" }
}
```

<a id="durable.step.name.numbered"></a>
**durable.step.name.numbered** · MUST · rows — A name whose id a step begun before it in this run of the function has takes `-2` at its own end, or the first of `-3`, `-4` and on whose id ([durable.step.name](#durable.step.name), [durable.step.name.fitted](#durable.step.name.fitted)) no such step has.

Why: the number is part of the name and is fitted with it, so an id stays within its length.

<a id="durable.step.attempt"></a>
**durable.step.attempt** · MUST · rows — An attempt is begun by `step.started`, the `timer.set` of its timeout and then what the step asks for.

<a id="durable.step.never"></a>
**durable.step.never** · MUST · rows — A step let go before the function next waits is recorded nowhere, and takes neither a name nor an `n`.

Why: whether a language begins a race's later branches once an earlier one has won then cannot be seen.

<a id="durable.step.refused"></a>
**durable.step.refused** · MUST · rows — A step that is, or has as its `undo`, one of these is refused: it is never begun, and the function fails there as by an error of its own ([durable.fails.unhandled](#durable.fails.unhandled)), which it may handle.

| key                 | The step                                    | Refused where                                                                                                                                                                              | example                                                                 |
| ------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `call`              | a `call`                                    | its `with` is no JSON object                                                                                                                                                               | `durable/steps.jsonl#a-step-refused-is-never-begun-and-can-be-caught`   |
| `until`             | an `until`                                  | its `at` is no `IsoTime`, or a day or an hour there is not, 30 February say                                                                                                                | `durable/steps.jsonl#a-step-refused-is-never-begun-and-can-be-caught`   |
| `long`              | one with a `timeoutMs`, or a `sleep`        | the `timeoutMs` is not a whole number from 1, the `ms` not one from 0, or either is above 3153600000000, a hundred years of 365 days                                                       | `durable/steps.jsonl#a-step-refused-is-never-begun-and-can-be-caught`   |
| `input`             | an `input`                                  | its `kind` is not spelled `input.<module>:<name>`, or is `input.durable:stop`                                                                                                              | `durable/steps.jsonl#an-input-a-step-cannot-take-is-refused`            |
| `signal`            | a `signal`                                  | its `name` is `input.message` or is spelled as a module input's kind, `input.<module>:<name>` ([transition.signal-name-free](../common/transition.md#transition.signal-name-free))         | `durable/steps.jsonl#a-signal-step-may-not-have-an-inputs-name`         |
| `retry`             | one with a `retry`                          | `attempts` is not a whole number from 1 to 1000, or `backoffMs` or `maxBackoffMs` is not one from 0 to 86400000, a day                                                                     | `durable/retry.jsonl#a-policy-out-of-bounds-is-refused`                 |
| `deep`              | a `call`, `op`, `child`, `prompt` or `gate` | its `with`, `about` or `request` nests deeper than 32 arrays and objects, counted on that value itself, an empty one being 1                                                               | `durable/steps.jsonl#a-value-may-nest-thirty-two-deep`                  |
| `undo`              | an `undo` step                              | its `step` is not the id of a step this run of the function has begun and no longer waits for, itself no `undo` step, whose record holds an `undo`; one begun since it last waited is none | `durable/undo.jsonl#an-undo-step-of-no-step-left-is-refused`            |
| `undo-kind`         | one with an `undo`                          | that `undo` has not exactly one key of [durable.step.asks](#durable.step.asks), a `call`, an `op` or a `child`, or holds an `undo` or an `n`                                               | `durable/steps.jsonl#an-undo-of-another-kind-is-refused`                |
| `output-as`         | an `undo` with `outputAs`                   | that is no text, or an empty one                                                                                                                                                           | `durable/steps.jsonl#an-output-is-given-under-a-name`                   |
| `no-object`         | an `undo` with `outputAs`                   | its `with` is no JSON object                                                                                                                                                               | `durable/undo.jsonl#an-undo-given-an-output-takes-an-object`            |
| `key-held`          | an `undo` with `outputAs`                   | its `with` has that key already, which would pass for the output                                                                                                                           | `durable/undo.jsonl#an-undo-that-holds-the-argument-already-is-refused` |
| `not-carried`       | an `op` or an `input`                       | the run's latest `director.resolved` does not declare its module, or an `op`'s module, at the version declared, has no such op                                                             | `durable/steps.jsonl#what-the-director-does-not-declare-is-refused`     |
| `child-not-carried` | a `child`                                   | the function's code holds the directors it may start and holds none of that name; where it holds no such list, the node judges ([child.owed.unserved](node.md#child.owed.unserved))        | `durable/steps.jsonl#a-child-the-code-does-not-hold-is-refused`         |
| `arguments`         | an `op`                                     | its module refuses its `with`                                                                                                                                                              | `durable/steps.jsonl#a-refusal-says-by-its-code-why`                    |

Why: no log could hold it, or its undo could not be sent. The bound is a fixed one, since one that hung on the clock could refuse at a replay what it took at first.

<a id="durable.step.refused.code"></a>
**durable.step.refused.code** · MUST · rows — The error of a refusal has the code `not-carried` where that, for a child too, is why, `invalid-arguments` for an op's arguments, and `threw` for any other; where several hold, `threw` comes first and `invalid-arguments` last.

Why: a function may handle a deployment that lacks something otherwise than a fault of its own.

<a id="durable.step.refused.again"></a>
**durable.step.refused.again** · MUST · rows — What is carried, and an op's arguments, are judged only for a step the log does not hold as its own.

Why: an ordinary deployment that drops a module would else park every run that once used it.

<a id="durable.step.refused.own"></a>
**durable.step.refused.own** · MUST · rows — The log holds a step where the id it would take, were the function to wait there, is that of one that asks the same ([durable.same](#durable.same)), and so does its `undo`, under the same `outputAs`, where that is what lacks.

Why: by the id alone, a step refused earlier would pass for the next of its name, which would then be begun twice.

<a id="durable.step.refused.own.id"></a>
**durable.step.refused.own.id** · MUST · rows — That id is the one [durable.step.name.numbered](#durable.step.name.numbered) gives, the steps begun since the function last waited counted in the order begun, and those of them let go not.

<a id="durable.step.refused.held"></a>
**durable.step.refused.held** · MUST · rows — A step the log holds so goes on by the log, whatever the code now carries: settled it gives its outcome, under way it is waited for, and an attempt due fails `not-carried` ([durable.retry.not-carried](#durable.retry.not-carried)).

Why: what was done stays done, and what is under way may still answer.

<a id="durable.step.refused.output"></a>
**durable.step.refused.output** · MUST · rows — The arguments of an `op` that is an undo with `outputAs` are judged when it is sent ([durable.retry.not-carried](#durable.retry.not-carried)) and not where it is asked for.

Why: the output is one of them, and is not known before.

<a id="durable.step.branches"></a>
**durable.step.branches** · MUST · rows — The branches of a group or a race run one at a time, in the order named, each to its next wait; those that ended then make place for the next, in that order, and so round until none ends.

Why: the order begun numbers the steps of one name, so it is the same in every language.

<a id="durable.step.branches.decided"></a>
**durable.step.branches.decided** · MUST · rows — The first branch, in the order named, whose end settles its group or race settles it, and the others are let go.

<a id="durable.step.let-go-code"></a>
**durable.step.let-go-code** · MUST · rows — Code that runs because its branch was let go, a clean-up say, begins no step: what it asks for is recorded nowhere.

Why: an effect begun by letting go would belong to no branch, and nothing would wait for it.

<a id="durable.step.at-once"></a>
**durable.step.at-once** · MUST · rows — A step whose answer is there at its start or next attempt (`now`, or what came early) settles in that decision, once no settled step is left to hand over: singly, as begun, the function running after each.

<a id="durable.step.at-once.untaken"></a>
**durable.step.at-once.untaken** · MUST · rows — A step takes an early answer only when its turn comes: let go before then it takes none and, asking for a signal, has awaited none; one whose answer a step before it took waits like any other.

Why: a signal awaited when its step began would be spent on a step that lost.

<a id="durable.order"></a>
**durable.order** · MUST · rows — The function is handed its settled steps one at a time in the order of their `settledSeq` ([view.steps.settled-seq](../common/view.md#view.steps.settled-seq)), whatever order it names them in, and runs to its next wait after each.

Why: who won a race is then the same whenever the function is run again.

<a id="durable.let-go"></a>
**durable.let-go** · MUST · rows — A step the function no longer waits for is let go: it gives up what it holds ([durable.let-go.gives-up](#durable.let-go.gives-up)), and `cancel.propagated` names as `by` the step the function was last handed.

<a id="durable.let-go.gives-up"></a>
**durable.let-go.gives-up** · MUST · rows — Before a step is let go or an attempt settles, it gives up in order: its timers `timeout-`, `retry-`, `sleep-` and the `quiet-` it awaits ([durable.undo.asked.given-up](#durable.undo.asked.given-up)) cleared, its gate cleared, its wait abandoned, its child asked to stop.

<a id="durable.let-go.unread"></a>
**durable.let-go.unread** · MUST · rows — Steps whose record cannot be read ([durable.read.unread](#durable.read.unread)) are let go after all others, by their ids in code points.

<a id="durable.let-go.unread.over"></a>
**durable.let-go.unread.over** · MUST · rows — A function that is over waits for no step whose record cannot be read, an `undo-s` too: it is let go in the decision that ends the function or, its cause booked, the first later one that finds it open.

Why: nothing may ever settle it, and nobody can say what it would do again.

<a id="durable.let-go.unread.over.owed"></a>
**durable.let-go.unread.over.owed** · MUST · rows — The step `s` of an `undo-s` let go so stays owed: its undo is not begun again, and once the other undos are made the run fails with the code `not-undone`, as where one failed for good ([durable.undo.failed](#durable.undo.failed)).

Why: a run that ends `not-undone` names `s` to a person.

<a id="durable.let-go.unread.over.by"></a>
**durable.let-go.unread.over.by** · MUST · rows — Let go in a later decision it names as `by` the step `durable-stop` where the run has it, and else the function's step that settled last; a child of it is told as [durable.stop.children.reason](#durable.stop.children.reason) has it.

<a id="durable.late"></a>
**durable.late** · MUST · rows — What a step no longer waits for changes nothing for the function. An output that its call of any kind (`call`, `op`, `prompt`) or child so gives is recorded, `durable:late { step, output? }`, where its `undo` has `outputAs`; a failure is not.

Why: the undo waits for that answer, and the kernel's state keeps nothing of a call that has answered.

<a id="durable.late.deep"></a>
**durable.late.deep** · MUST · rows — An output with which `durable:late` would nest deeper than an event may ([event.depth.parse](../common/event.md#event.depth.parse)) is not recorded: the event is `{ step }` alone. The step's output is then not known, whatever its other attempts gave.

Why: the undo is still owed, and a tool finds the effect by a key of its own.

<a id="durable.retry.when"></a>
**durable.retry.when** · MUST · rows — A failed attempt is followed by another, by the first of these that holds:

| #   | key      | when                                                                                                           | answer                                                                | example                                                                            |
| --- | -------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1   | `none`   | the record has no `retry`                                                                                      | no                                                                    | `durable/retry.jsonl#a-step-with-no-retry-is-tried-once`                           |
| 2   | `spent`  | the attempt was the last of `attempts`, the first counted                                                      | no                                                                    | `durable/retry.jsonl#a-failure-is-tried-again-until-its-attempts-are-spent`        |
| 3   | `unless` | `unless` names the code                                                                                        | no                                                                    | `durable/retry.jsonl#only-and-unless-pick-the-codes`                               |
| 4   | `only`   | there is an `only` and it does not name the code                                                               | no                                                                    | `durable/retry.jsonl#only-and-unless-pick-the-codes`                               |
| 5   | `doubt`  | the attempt is in doubt ([durable.doubted](#durable.doubted), [durable.doubted.child](#durable.doubted.child)) | yes if the record says `idempotent`, whatever the error says, else no | `durable/retry.jsonl#a-crash-is-no-reason-to-repeat-a-call-that-is-not-idempotent` |
| 6   | `said`   | the error says `retryable: false`                                                                              | no                                                                    | `durable/steps.jsonl#a-tool-that-says-not-again-is-tried-once`                     |
| 7   | `other`  | any other                                                                                                      | yes                                                                   | `durable/steps.jsonl#an-op-keeps-its-key-at-every-attempt`                         |

<a id="durable.retry"></a>
**durable.retry** · MUST · rows — `retry { attempts, backoffMs, maxBackoffMs?, only?, unless? }` says how often a step is made, the first time counted, how long it waits between and which codes are tried again.

<a id="durable.retry.wait"></a>
**durable.retry.wait** · MUST · rows — Attempt k, from 2, waits for the timer `retry-<step>-<k>`: `backoffMs` doubled k-2 times, at most `maxBackoffMs`; no less than the failure's `retryAfterMs`, rounded up; and at most a day. It is begun by `step.started`, the record unchanged.

<a id="durable.retry.writes"></a>
**durable.retry.writes** · MUST · rows — `step.failed` says `retriesExhausted: false` when another attempt follows and true whenever none does. After it come `durable:doubted` if due and, where one follows, the retry's `timer.set` and `step.attemptScheduled`.

<a id="durable.retry.not-carried"></a>
**durable.retry.not-carried** · MUST · rows — A step's attempt due again, or any attempt of an undo, that [durable.step.refused](#durable.step.refused) would refuse as not carried or for an op's arguments is begun and fails at once with the code `not-carried`, no timer set and nothing issued.

Why: code that took the run over may lack what a record names. A failure is seen, and is tried again by the next deployment.

<a id="durable.retry.not-carried.goes-on"></a>
**durable.retry.not-carried.goes-on** · MUST · rows — So does a step's attempt where its `undo` is what lacks. Neither is in doubt, and the `retry` applies.

<a id="durable.timeout"></a>
**durable.timeout** · MUST · rows — `timeoutMs` bounds each attempt. At its timer the attempt fails with the code `timeout`, what it held given up as by any that settles; its call is left to answer.

<a id="durable.doubted"></a>
**durable.doubted** · MUST · rows — An attempt of a `call`, `op`, `prompt` or `child` that failed with the code `timeout`, `interrupted`, `aborted` or `port-error` is in doubt: it may have had its effect. No other step's ever is.

Why: the view keeps a step's last error alone, and one that failed plainly says nothing of the attempt before it. A wait has no effect to doubt.

<a id="durable.doubted.child"></a>
**durable.doubted.child** · MUST · rows — An attempt of a `child` is in doubt too where its child ended `cancelled`, whatever its error, without this step having asked, or failed with the code `not-undone`.

Why: a cancel undoes nothing, and `not-undone` says that effects remain: the undo of the step is all that could take them back.

<a id="durable.doubted.recorded"></a>
**durable.doubted.recorded** · MUST · rows — The first attempt in doubt of a step is recorded, `durable:doubted { step }`, tried again or not, `undo` or none.

<a id="durable.kept"></a>
**durable.kept** · MUST · rows — A message or a module's input that comes when no step waits for it, the function over or not, is recorded, `durable:kept { inputId, kind, data? }`, `data` what the step that takes it gives.

Why: neither has a view in the kernel's state, as an early signal has, and it would be lost.

<a id="durable.kept.deep"></a>
**durable.kept.deep** · MUST · rows — A `data` with which `durable:kept` would nest deeper than an event may ([event.depth.parse](../common/event.md#event.depth.parse)) is not recorded: the event is `{ inputId, kind }` alone.

Why: a decision that cannot be appended would end the run at an input from outside.

<a id="durable.kept.deep.given"></a>
**durable.kept.deep.given** · MUST · rows — The step that takes an input kept with no `data` gives null, whatever the input held. A step that waits when such an input comes gives what it holds, however deep.

Why: the input itself stands in the log, and the step's `inputId` names it.

<a id="durable.kept.taken"></a>
**durable.kept.taken** · MUST · rows — A kept input is taken once, in the order kept, by the first step to ask for its kind; that some step's `inputId` names it is all that says it was taken.

<a id="durable.same"></a>
**durable.same** · MUST · rows — A step the function begins is the log's own when their ids are equal and so, as JSON values, is what they ask, by the keys named here alone ([durable.shapes.open](#durable.shapes.open)):

| The step | The key            | What must be equal                               | example                                                                  |
| -------- | ------------------ | ------------------------------------------------ | ------------------------------------------------------------------------ |
| `call`   | `call`             | `tool` and `with`                                | `durable/changed.jsonl#a-step-that-asks-for-another-thing-parks`         |
| `op`     | `op`               | `module`, `op` and `with`                        | `durable/changed.jsonl#an-op-refused-for-its-arguments-is-not-the-next`  |
| `child`  | `child`            | `director` and `with`, not `hash`                | `durable/changed.jsonl#what-need-not-be-equal-may-change`                |
| `prompt` | `prompt`           | `about`, not `source` or `instructions`          | `durable/changed.jsonl#what-need-not-be-equal-may-change`                |
| `gate`   | `gate`             | `type`, not `request`                            | `durable/changed.jsonl#what-need-not-be-equal-may-change`                |
| `signal` | `signal`           | `name` and `of`                                  | `durable/changed.jsonl#a-key-not-named-in-what-a-step-asks-is-no-change` |
| `input`  | `input`            | the `kind`                                       | `durable/changed.jsonl#a-key-not-named-in-what-a-step-asks-is-no-change` |
| `undo`   | `undo`             | the `step`                                       | `durable/changed.jsonl#the-undo-of-another-step-is-another-step`         |
| `sleep`  | `sleep` or `until` | that it is one of the two, not which or how long | `durable/changed.jsonl#what-need-not-be-equal-may-change`                |
| `bare`   | `message` or `now` | that it is that one                              | `durable/changed.jsonl#a-message-for-the-time-is-another-step`           |

Why: a key one SDK adds would else park every run another takes over, and no engine sends it.

<a id="durable.same.free"></a>
**durable.same.free** · MUST · rows — All else in the record may change under a live run, and a step already begun keeps the record it was begun with.

Why: a policy, a wording or a length of wait is not what the step did.

<a id="durable.same.undo"></a>
**durable.same.undo** · MUST · rows — The undo of a step, owed or asked for by `undo { step }`, is the one the log's record of the step holds, and is refused where that holds none, whatever the function now says.

Why: it was fixed when the step began, and the engine's own undos know no other.

<a id="durable.changed.when"></a>
**durable.changed.when** · MUST · rows — Until the function has come to its next wait after the last step it was handed in earlier decisions, it is held against the log and writes nothing. The first of these it meets is the problem's `why`:

| `why`     | The function                                                                                                                                                                                   | When it is looked for                                          | example                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------- |
| `unread`  | it is not looked at: the log holds `step`, whose record cannot be read ([durable.read.unread](#durable.read.unread)), or which completed with an output since erased, a step of the function's | before it is run; the first by id, in code points              | `durable/changed.jsonl#a-record-that-cannot-be-read-parks`           |
| `asks`    | it begins `step`, asking for another thing than the log's                                                                                                                                      | at each wait, by the order begun                               | `durable/changed.jsonl#a-step-that-asks-for-another-thing-parks`     |
| `begins`  | it begins `step`, which the log does not hold                                                                                                                                                  | at each wait, by the order begun                               | `durable/changed.jsonl#a-step-the-log-does-not-hold-parks`           |
| `lets-go` | it has let go of `step`, which is still open once the cause is booked                                                                                                                          | at each wait, before what it began                             | `durable/changed.jsonl#a-step-let-go-too-early-parks`                |
| `gone`    | it has not begun `step`, which it is to be handed next, or which the log holds when it stands where it stood                                                                                   | at each hand-over; then, with `waits`, in one pass by `n`      | `durable/changed.jsonl#a-step-gone-parks`                            |
| `waits`   | it waits for `step`, which the log let go                                                                                                                                                      | when it stands where it stood, with `gone`, in one pass by `n` | `durable/changed.jsonl#a-wait-for-a-step-let-go-parks-and-not-hangs` |
| `ends`    | it has ended, with no `step` named                                                                                                                                                             | at once, before what it let go or began                        | `durable/changed.jsonl#a-function-that-ends-early-parks`             |

Why: code that quietly went on would do a thing twice, skip it, or wait for what never comes.

<a id="durable.changed.none"></a>
**durable.changed.none** · MUST · rows — A function that has a run whose log holds no `step.started` is held against nothing: it is begun as at a start, whatever director decided before, and what that director left in flight changes nothing for it.

Why: there is nothing it could do twice or skip. A log that holds another director's step parks as `unread` ([durable.read.unread.engine](#durable.read.unread.engine)).

<a id="durable.changed.none.inputs"></a>
**durable.changed.none.inputs** · MUST · rows — A message or a module's input that the log of such a run holds from before, with no `durable:kept`, is taken by no step.

Why: only what is kept, or comes while a step waits, is given to one ([durable.kept.taken](#durable.kept.taken)).

<a id="durable.changed.parks.hashes"></a>
**durable.changed.parks.hashes** · MUST · rows — `directorHash` is the hash the run is under, and `was` another: the one the run last went on under. It is absent where the first of these that holds gives none, or gives `directorHash` itself:

| key        | when                                                                                                                       | answer                                                                                                  | example                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `again`    | the decision clears the gate of the run's last park                                                                        | the `wentOnHash` of that gate's `parked`                                                                | `durable/changed.jsonl#a-denial-of-an-earlier-park-changes-nothing` |
| `workflow` | the decision clears a gate that another director parked the run at ([durable.changed.workflow](#durable.changed.workflow)) | the `wentOnHash` of its `parked`                                                                        | `durable/changed.jsonl#a-function-takes-a-parked-documents-run`     |
| `first`    | the decision is the first under `directorHash`                                                                             | the hash the log held before ([view.status.previous-hash](../common/view.md#view.status.previous-hash)) | `durable/changed.jsonl#the-undo-of-another-step-is-another-step`    |
| `later`    | any other                                                                                                                  | none                                                                                                    | `durable/changed.jsonl#parked-with-no-was-then-again`               |

Why: a reader can name both versions, and the run goes back to the one it fits ([exec.resolve](executor.md#exec.resolve)), unless it went on under `directorHash` itself. A `durable:parked` can be erased, and a gate's `parked` cannot.

<a id="durable.changed.parks.seen"></a>
**durable.changed.parks.seen** · MUST · rows — `seen` is the highest `settledSeq` of one of the function's steps, one that cannot be read among them, that had completed or failed before this cause, 0 for none; parked again, a run keeps the `seen` it had.

Why: that is the last step the function was handed: one let go it never was. It has yet to be handed what settles meanwhile, and only this says from where.

<a id="durable.changed.parks.gate"></a>
**durable.changed.parks.gate** · MUST · rows — A parked run opens the gate `durable-changed-<k>`, `k` the number of `durable:parked` in the log with this one: an approval whose request is its `{ problem }`, and whose `parked` holds its `directorHash` and, as `wentOnHash`, its `was`, else `directorHash`.

Why: it stands in the list of what waits for a person, who learns which code parked the run. A problem names a step and not what it asked, which whoever reads the gate may not read.

<a id="durable.changed.books"></a>
**durable.changed.books** · MUST · rows — A parked run still books what comes: steps settle and are tried again, timers fire, inputs are kept and an undo awaited is begun, as ever.

<a id="durable.changed.goes-on"></a>
**durable.changed.goes-on** · MUST · rows — A function that fits again is handed the steps that settled after `seen`, in their order, and goes on; one that does not is parked again.

<a id="durable.changed.denied"></a>
**durable.changed.denied** · MUST · rows — An answer at the gate of the last park whose `decision` is `denied` ends the function as a stop does ([durable.stop.step](#durable.stop.step)), whatever the director's hash: the step's output is the whole answer, the code `durable-changed`, the message the answer's `reason`.

<a id="durable.changed.undecided"></a>
**durable.changed.undecided** · MUST · rows — Any other answer at that gate that is no approval decides nothing of itself: it is recorded, and the gate stays open and the run parked unless the cause tries the run ([durable.changed.tried](#durable.changed.tried)).

Why: a denial undoes what the function did, so only an answer that says so does it. A document's denial ([sdk.workflow.changed.denied](sdk.md#sdk.workflow.changed.denied)) undoes nothing, and there any such answer denies.

<a id="durable.undo.record"></a>
**durable.undo.record** · MUST · rows — `undo` in a step's record is the whole record of the step that takes back its effect: a `call`, an `op` or a `child`, with no `n` or `undo`, and `retry` and `idempotent` always. Beside it may stand `outputAs` ([durable.undo.output](#durable.undo.output)).

Why: it is run from the log, by any engine, and may be made twice.

<a id="durable.undo.record.keys"></a>
**durable.undo.record.keys** · MUST · rows — A key of a record's `undo` that this version does not name, at any depth, is carried into the record of `undo-s` as it is.

Why: a later version's key then outlives an engine that took the run over.

<a id="durable.undo.owed"></a>
**durable.undo.owed** · MUST · rows — A step with an `undo` is owed it when it completed, was ever recorded in doubt or, being a `call`, an `op`, a `prompt` or a `child`, was let go. One that only failed plainly is not.

<a id="durable.undo.order"></a>
**durable.undo.order** · MUST · rows — Once the function is over and no child it stopped is waited for ([durable.stop.children.waits](#durable.stop.children.waits)), the undos owed run one at a time, the step with the highest `n` first, and then the run fails with the error of `durable:ended`.

<a id="durable.undo.step"></a>
**durable.undo.step** · MUST · rows — The undo of a step `s` is the step `undo-s`, begun with the `undo` of its record, as [durable.undo.output](#durable.undo.output) has it sent, and tried again by its own `retry`.

<a id="durable.undo.output"></a>
**durable.undo.output** · MUST · rows — An `undo` whose `outputAs` names a key is sent the step's output as that key of its `with`, and is sent without the key where the output is not known ([durable.undo.output.known](#durable.undo.output.known)).

Why: the undo is fixed when its step begins, and a refund has to name the charge; without it the tool looks for the effect by a key of its own.

<a id="durable.undo.output.recorded"></a>
**durable.undo.output.recorded** · MUST · rows — The output handed over is the value `step.completed` or `durable:late` holds, as it stands there: a text is given as a text, though it reads as JSON.

Why: an undo is made from the log alone, by any engine; what a typed language made of the text for its function is that language's own.

<a id="durable.undo.output.known"></a>
**durable.undo.output.known** · MUST · rows — A step's output is known when its undo begins if what its attempts have given, by `step.completed` or `durable:late`, is all one JSON value, null too; if none gave any, two differ, or one was erased, it is not.

Why: two that differ may be two effects, and an undo told of one would leave the other.

<a id="durable.undo.output.deep"></a>
**durable.undo.output.deep** · MUST · rows — An output with which the undo's `with` would nest deeper than 32 ([durable.step.refused](#durable.step.refused)) is not known.

<a id="durable.undo.output.sent"></a>
**durable.undo.output.sent** · MUST · rows — The record of the step `undo-s` holds the `with` as sent and no `outputAs`, at every attempt the same, whatever the step gives meanwhile.

Why: the record then says what was asked, and no engine sets the key twice.

<a id="durable.undo.waits"></a>
**durable.undo.waits** · MUST · rows — An undo waits until every call of its step, whichever attempt's and however the step ended, has its outcome, and every child spawned for the step, of any attempt, has ended.

Why: an undo that ran before the thing it undoes would undo nothing.

<a id="durable.undo.waits.limit"></a>
**durable.undo.waits.limit** · MUST · rows — Where the step has a `timeoutMs`, each such wait lasts at most that, by the timer `quiet-<step>`: set when the undo is first to be begun and cannot be, anew where it was cleared, and cleared once it can.

<a id="durable.undo.failed"></a>
**durable.undo.failed** · MUST · rows — An undo that fails for good stops no other, and the run then fails with the code `not-undone`.

<a id="durable.stop"></a>
**durable.stop** · MUST · rows — The module's input `input.durable:stop { reason? }` ends the function with the code `stopped` and the reason as its message, and undoes what it did, parked or not.

Why: a module's input has a checked shape and is refused by a run that is no durable function's, where a signal would wait unmatched for good.

<a id="durable.stop.once"></a>
**durable.stop.once** · MUST · rows — A stop of a run whose function is over is no step and is not kept ([durable.kept](#durable.kept)): its input alone stands in the log, and the decision does what the log still owes, as at any cause.

<a id="durable.stop.children.reason"></a>
**durable.stop.children.reason** · MUST · rows — The `reason` a child is given is that of the stop or the denial that ended the function, where one was given, an empty text too, else the `code` of the error in `durable:ended`.

Why: an engine's own words would be data in another run's log, which that run's function may branch on.

<a id="durable.stop.children.waits"></a>
**durable.stop.children.waits** · MUST · rows — Each child so stopped is waited for before any undo owed and the run's end: no longer than its step's `timeoutMs` where it has one, by timer `quiet-<step>`, set after `durable:ended` in the order begun, cleared once the child ends.

Why: a parent that ended would have its children cancelled in the midst of their undos ([child.owed.no-outliving](node.md#child.owed.no-outliving)).

<a id="durable.stop.children.limit"></a>
**durable.stop.children.limit** · MUST · rows — When that timer fires first the child is cancelled, by a `child.cancelRequested` with no `input`, and its step's undo then waits for nothing of the step, a child of an earlier attempt neither; [durable.read.unanswered](#durable.read.unanswered) names the step until they end.

<a id="durable.shapes.open"></a>
**durable.shapes.open** · MUST · rows — The module's events and its input, and a step's record, may hold keys this version does not name, which are let be and mean nothing.

<a id="durable.cancel"></a>
**durable.cancel** · MUST · rows — On `input.cancel` the engine writes `cancel.propagated` for each open step, in the order of [durable.read.waiting](#durable.read.waiting), an undo's too, and nothing else; nothing is undone.

Why: a cancel is at once, and a stop is what cleans up.

<a id="durable.read.phase"></a>
**durable.read.phase** · MUST · rows — Without the function, a reader says where a run stands by the first of these that holds:

| #   | key       | when                                                                                                      | answer                                     | example                                                            |
| --- | --------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| 1   | `ended`   | the run is not `running`                                                                                  | reads as `ended`                           | `durable/stop.jsonl#a-cancel-undoes-nothing-and-says-what-is-owed` |
| 2   | `undoing` | `durable:ended` is recorded                                                                               | reads as `undoing`                         | `durable/read.jsonl#an-undoing-run-says-why-it-ended`              |
| 3   | `parked`  | the gate of the last `durable:parked` is open ([durable.changed.parks.gate](#durable.changed.parks.gate)) | reads as `parked`, with the last `problem` | `durable/read.jsonl#a-parked-run-says-why`                         |
| 4   | `running` | otherwise                                                                                                 | reads as `running`                         | `durable/read.jsonl#a-running-run-says-what-it-waits-for`          |

<a id="durable.read.refused"></a>
**durable.read.refused** · MUST · rows — A run that is no durable function's ([durable.run](#durable.run)) is refused `no-durable-module`, and one of a version not known `module-version` ([durable.version.unknown](#durable.version.unknown)).

<a id="durable.read.waiting"></a>
**durable.read.waiting** · MUST · rows — The steps a run that has not ended waits for are its open steps: the function's in the order begun, then the undos, that of the step begun last first, one of a step not read last, by its id.

<a id="durable.read.owed"></a>
**durable.read.owed** · MUST · rows — The steps owed an undo that no undo has completed for are read from the log of any run, the last begun first; and with them any whose call or child gave an output after its undo was begun.

Why: a cancel, a failed undo or a race's loser may leave an effect behind, and a person has to know: the engine makes no undo twice, so what stays owed is undone by hand.

<a id="durable.read.owed.ended"></a>
**durable.read.owed.ended** · MUST · rows — In a run that ended, a step still open counts as let go. In one that completed, a step that completed and was never in doubt is owed nothing, unless its `undo-<step>` was begun and has not completed.

Why: a function that completed has accepted what it was handed, and only that; an undo it asked for and did not get it has not.

<a id="durable.read.unanswered"></a>
**durable.read.unanswered** · MUST · rows — The steps that settled while a call of theirs, or a child, has not ended are named, in the order of [durable.read.waiting](#durable.read.waiting).

Why: whatever was undone, such a call may still have its effect.

<a id="durable.read.unread"></a>
**durable.read.unread** · MUST · rows — A step whose record is absent, erased or unreadable ([durable.read.unreadable](#durable.read.unreadable)) is named in `unread`, in the order of the first `step.started`, and in none of `waiting`, `owed` and `unanswered`. Every step begun is read or named there.

Why: what cannot be read is said to be so, and not passed over as nothing owed.

<a id="durable.read.erased"></a>
**durable.read.erased** · MUST · rows — An output that was erased makes no step unread: the reader says of the step what it says of any.

Why: the reader reads no output, only that there was one.

<a id="durable.read.unreadable"></a>
**durable.read.unreadable** · MUST · rows — A step's record is unreadable where one of these holds, keys this version does not name passed over:

| key          | What                                                           | Unreadable where                                                                                                                                                                                                                                                                                                     | example                                              |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `object`     | the record                                                     | it is no JSON object                                                                                                                                                                                                                                                                                                 | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `kind`       | the keys of [durable.step.asks](#durable.step.asks) and `stop` | it has none of them or several; `undo` is one of them only where none of the others is beside it and its `step` is a text                                                                                                                                                                                            | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `value`      | the value of that key                                          | it is no JSON object                                                                                                                                                                                                                                                                                                 | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `n`          | `n`                                                            | it is no whole number from 1 to 9007199254740991, or is absent where the step's id is not `durable-stop` and does not begin with `undo-`                                                                                                                                                                             | `durable/changed.jsonl#a-record-with-no-place-parks` |
| `retry`      | `retry`                                                        | it is there and is no JSON object, or holds what [durable.step.refused](#durable.step.refused) refuses of a `retry`, an absent `attempts` or `backoffMs` too, or an `only` or `unless` that is no list of texts                                                                                                      | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `timeout`    | `timeoutMs`                                                    | it is there and is no whole number from 1 to 3153600000000                                                                                                                                                                                                                                                           | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `idempotent` | `idempotent`                                                   | it is there and is not `true`                                                                                                                                                                                                                                                                                        | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `asked`      | the value of that key, of the step or of its `undo`            | [durable.step.refused](#durable.step.refused) would refuse it where asked, its cases `undo`, `not-carried`, `child-not-carried` and `arguments` aside, or a key that [durable.step.asks](#durable.step.asks) names in it is not of its type or, `with` of an `op` or a `child` aside and those marked `?`, is absent | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `undo`       | an `undo` that is not the record's kind                        | it has not exactly one key of [durable.step.asks](#durable.step.asks), a `call`, an `op` or a `child`, holds an `undo` or an `n`, or is unreadable by the lines above, `n` aside                                                                                                                                     | `durable/read.jsonl#what-makes-a-record-unreadable`  |
| `output-as`  | the `outputAs` of such an `undo`                               | it is there and is no text, or an empty one                                                                                                                                                                                                                                                                          | `durable/read.jsonl#what-makes-a-record-unreadable`  |

Why: an engine could not go by it, and each decision would fail anew. `readable` in the schema of the record says the same, but for a depth, a day there is not and a key held.

<a id="durable.read.unread.events"></a>
**durable.read.unread.events** · MUST · rows — Where one of the module's events is absent, erased, or lacks a field read from it, one of another type counting as none, the answer is `{ unread: true }` and nothing else:

| key       | The event         | What is read from it                                             | example                                               |
| --------- | ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `doubted` | `durable:doubted` | `step`, a text                                                   | `durable/read.jsonl#a-doubt-whose-step-is-no-text`    |
| `parked`  | `durable:parked`  | `problem`, an object with a text `why` and a text `step` or none | `durable/changed.jsonl#a-park-that-holds-null-counts` |
| `ended`   | `durable:ended`   | `error`, a `Failure`                                             | `durable/read.jsonl#an-end-whose-error-is-no-failure` |

Why: no part of what is recorded there can be told from the rest.

<a id="durable.read.unread.events.stop"></a>
**durable.read.unread.events.stop** · MUST · rows — An `input.durable:stop` is none of these: with its `data` erased, the answer is what it would be.

Why: the step `durable-stop` holds what it said.

<a id="durable.read.unread.events.engine"></a>
**durable.read.unread.events.engine** · MUST · rows — An engine takes an event of the module that lacks a field of its kind, one of another type counting as none, for one of its kind and takes nothing else from it:

| key       | The event                           | What it is                                                                                                            | example                                                                               |
| --------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `ended`   | `durable:ended`                     | the function is over; the run fails with the code `unread` where it would fail with the error                         | `durable/undo.jsonl#events-that-hold-null-are-events-of-their-kind`                   |
| `parked`  | `durable:parked`                    | a park that counts in `k` ([durable.changed.parks.gate](#durable.changed.parks.gate)), its `seen` 0 and its hash none | `durable/changed.jsonl#a-park-that-cannot-be-read-counts`                             |
| `doubted` | `durable:doubted` or `durable:late` | one that names no step                                                                                                | `durable/undo.jsonl#an-undo-that-failed-is-not-undone-though-the-doubt-names-no-step` |
| `kept`    | `durable:kept`                      | an input that no step takes                                                                                           | `durable/undo.jsonl#events-that-hold-null-are-events-of-their-kind`                   |

Why: passed over, an end would run again a function that was let go of and undone, and a park would open a gate whose id was used.

<a id="durable.read.unread.engine"></a>
**durable.read.unread.engine** · MUST · rows — An engine that meets such a record books the step as one with no other key, not tried again and waited for by nothing, and parks the run with the problem `unread` where it would run the function.

<a id="durable.read.unread.settles"></a>
**durable.read.unread.settles** · MUST · rows — Such a step is settled by the outcome of its call, its child's end, an answer at its gate or its timers `timeout-s-k` and `sleep-s`, and by no signal, message or module's input.

Why: the log says whose those are, and only the record says what else the step waits for.

<a id="durable.read.doubted"></a>
**durable.read.doubted** · MUST · rows — `doubted` names every step ever recorded in doubt, in the order recorded.

Why: whoever compares two systems by hand begins there.
