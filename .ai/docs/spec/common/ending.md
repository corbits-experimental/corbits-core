# Every role: ending

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [ending.once](#endingonce)
- [ending.kinds](#endingkinds)
- [ending.after](#endingafter)

## ending.once

<a id="ending.once"></a>
**ending.once** · MUST · rows — A run has at most one terminal event (`run.completed`, `run.failed`, `run.cancelled`).

## ending.kinds

<a id="ending.kinds"></a>
**ending.kinds** · MUST · rows — `TERMINAL_KINDS` lists the terminal kinds and `isTerminal(state)` says whether a run has a terminal event.

## ending.after

<a id="ending.after"></a>
**ending.after** · MUST · rows — After a terminal event the log takes only the outcomes of intents still in flight, `input.refused`, `values.erased` and the stops of the run's live sidecars ([transition.ended-records-only](transition.md#transition.ended-records-only)), and nothing is decided on them.
