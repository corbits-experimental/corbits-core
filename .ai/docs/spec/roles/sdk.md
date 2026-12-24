# Role: sdk

Generated from the rule records. Do not edit. Protocol 0.49.0.

The SDK compiles agent and workflow definitions to directors.

## Contents

- [failure](#failure)
- [child](#child)
- [module](#module)
- [view](#view)
- [abi](#abi)
- [sdk](#sdk)

## failure

<a id="failure.interrupted.sdk"></a>
**failure.interrupted.sdk** · MUST · rows — The SDK re-issues an interrupted inference within its retry budget.

## child

<a id="child.run-id"></a>
**child.run-id** · MUST · rows — The run id of a child that a step runs is `<runId>-<step>-<n>`, `n` the attempt (a loop's iteration) and `<step>` the step id with `_` doubled and `-` written `_h`.

Why: so no two children share one.

<a id="child.run-id.long"></a>
**child.run-id.long** · MUST · rows — A child's run id past 128 characters is its first 111, `_`, and the 16 hex digits of the FNV-1a 64 of the whole.

## module

<a id="module.key.workflow-step"></a>
**module.key.workflow-step** · MUST · rows — A workflow step's key names its run, `<runId>/call-<stepId>`, the same on every attempt.

## view

<a id="view.order.workflow.cancel"></a>
**view.order.workflow.cancel** · MUST · rows — A workflow's cancel stops its steps in ascending code-unit order of step id and asks its children to stop in the order spawned.

## abi

<a id="abi.library.other-instruction"></a>
**abi.library.other-instruction** · MUST · rows — Any other instruction (SIMD, threads, reference types, tail calls, exceptions) refuses the library, naming its opcode.

Example `wasm/abi.jsonl#metered-at-load`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a0e0205004180080b0600d0701a000b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "unmeterable" }, "found": "0xd0" }
}
```

<a id="abi.library.unread-encoding"></a>
**abi.library.unread-encoding** · MUST · rows — An encoding the engine may take that the meter cannot read exactly refuses the library, named by what was found:

| encoding                  | refused when                                                             |
| ------------------------- | ------------------------------------------------------------------------ |
| a load or store           | its flags name a memory index (multiple memories)                        |
| a local                   | its type is not `i32`, `i64`, `f32` or `f64`                             |
| a `block`, `loop` or `if` | its type is not empty, one of `i32`, `i64`, `f32`, `f64` or a type index |

Example `wasm/fuel.jsonl#a-block-of-a-reference-type`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a130205004180080b0b00026302d0020b1a42000b0b0100"
    },
    "memory": { "initial": 1, "maximum": 2 },
    "calls": []
  },
  "answer": {
    "valid": true,
    "refused": { "code": "unmeterable" },
    "found": "a block of type 0x63"
  }
}
```

<a id="abi.library.never-unmetered"></a>
**abi.library.never-unmetered** · MUST · rows — A library with such an instruction or encoding is refused, never run with a part unmetered.

Example `wasm/fuel.jsonl#a-block-of-a-reference-type`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a130205004180080b0b00026302d0020b1a42000b0b0100"
    },
    "memory": { "initial": 1, "maximum": 2 },
    "calls": []
  },
  "answer": {
    "valid": true,
    "refused": { "code": "unmeterable" },
    "found": "a block of type 0x63"
  }
}
```

<a id="abi.memory.limits"></a>
**abi.memory.limits** · MUST · rows — The host makes `env.memory` to the limits the library declares.

<a id="abi.memory.zeroed"></a>
**abi.memory.zeroed** · MUST · rows — The host zeroes `env.memory` before every call.

<a id="abi.memory.regrown"></a>
**abi.memory.regrown** · MUST · rows — Once a call has grown `env.memory`, the host makes a new one.

<a id="abi.imports.other-refused"></a>
**abi.imports.other-refused** · MUST · rows — Any other import refuses the library.

Example `wasm/abi.jsonl#other-imports-refused`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e600000021a0203656e76066d656d6f72790201010203656e76036e6f7700020302010007090105616c6c6f6300010a070105004180080b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "imports-other" } }
}
```

<a id="abi.imports.no-maximum-refused"></a>
**abi.imports.no-maximum-refused** · MUST · rows — A memory with no maximum refuses the library.

Example `wasm/abi.jsonl#no-maximum-refused`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e600000020f0103656e76066d656d6f72790200010302010007090105616c6c6f6300000a070105004180080b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "no-maximum" } }
}
```

<a id="abi.exports.no-alloc-refused"></a>
**abi.exports.no-alloc-refused** · MUST · rows — A library that exports no `alloc` is refused.

Example `wasm/abi.jsonl#no-alloc-refused`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020301000701000a01000b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "no-alloc" } }
}
```

<a id="abi.exports.host-names"></a>
**abi.exports.host-names** · MUST · rows — A name beginning `corbits_` is the host's: a library exporting one is refused.

Example `wasm/abi.jsonl#host-names-refused`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107180205616c6c6f6300000c636f72626974735f6675656c00010a0b0205004180080b0300000b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "host-name" } }
}
```

<a id="abi.call.steps"></a>
**abi.call.steps** · MUST · rows — The host makes a fresh instance over the zeroed memory, runs its start function if it has one, calls `alloc` with the input's length, writes the input there and calls the function with its address and length.

<a id="abi.call.input"></a>
**abi.call.input** · MUST · rows — The input is UTF-8 JSON: the one argument, or several as a list, `undefined` as `null`.

<a id="abi.call.dropped"></a>
**abi.call.dropped** · MUST · rows — The instance is dropped after the call, so nothing it kept survives.

<a id="abi.fuel.charge.region"></a>
**abi.fuel.charge.region** · MUST · rows — Each time a region is entered (a function called, a loop entered or branched back to) the call spends its count plus 9.

Example `wasm/fuel.jsonl#region-charges`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a300205004180080b28004110410741a001fc0b000340410041002d000041016a3a000041002d00004103470d000b42000b0b0100"
    },
    "memory": { "initial": 1, "maximum": 2 },
    "calls": [{ "fn": "f", "input": "null" }]
  },
  "answer": { "valid": true, "calls": [{ "said": "", "spent": 100 }] }
}
```

<a id="abi.fuel.charge.bulk"></a>
**abi.fuel.charge.bulk** · MUST · rows — `memory.copy`, `memory.fill` and `memory.init` spend their length (unsigned) divided by 16, rounded down, before they run.

Example `wasm/fuel.jsonl#region-charges`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a300205004180080b28004110410741a001fc0b000340410041002d000041016a3a000041002d00004103470d000b42000b0b0100"
    },
    "memory": { "initial": 1, "maximum": 2 },
    "calls": [{ "fn": "f", "input": "null" }]
  },
  "answer": { "valid": true, "calls": [{ "said": "", "spent": 100 }] }
}
```

<a id="abi.fuel.exhausted"></a>
**abi.fuel.exhausted** · MUST · rows — A charge that leaves the call's fuel below zero traps, and the call fails with:

```
wasm function <name>: ran out of fuel (1000000000 a call, fixed by function ABI 1): give the call less to do (a map step calls the function once per item) or do the work in a tool
```

Example `wasm/abi.jsonl#out-of-fuel`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f630000047370696e00010a100205004180080b080003400c000b000b0b0100"
    },
    "calls": [{ "fn": "spin", "args": [1] }]
  },
  "answer": {
    "functions": ["spin"],
    "calls": [{ "refused": { "code": "out-of-fuel" } }]
  }
}
```

<a id="abi.fuel.metered-at-load"></a>
**abi.fuel.metered-at-load** · MUST · rows — The host meters the library this way when it loads it.

Example `wasm/abi.jsonl#metered-at-load`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020303020001070d0205616c6c6f630000016600010a0e0205004180080b0600d0701a000b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "unmeterable" }, "found": "0xd0" }
}
```

<a id="abi.trap.fails"></a>
**abi.trap.fails** · MUST · rows — A trap fails the call.

Example `wasm/abi.jsonl#a-trap-fails-the-call`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f63000004626f6f6d00010a0b0205004180080b0300000b0b0100"
    },
    "calls": [{ "fn": "boom", "args": [1] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "trap" } }]
  }
}
```

<a id="abi.trap.message.read"></a>
**abi.trap.message.read** · MUST · rows — The host reads `trap_message` after any trap but running out of fuel, on the fuel the call has left.

Example `wasm/abi.jsonl#trap-message-on-the-fuel-left`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030403000101071f0305616c6c6f63000004626f6f6d00010c747261705f6d65737361676500020a140305004180080b0300000b080003400c000b000b0b0100"
    },
    "calls": [{ "fn": "boom", "args": [1] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "trap" } }]
  }
}
```

<a id="abi.trap.message.fails"></a>
**abi.trap.message.fails** · MUST · rows — If `trap_message` fails too, the trap's own message is reported.

Example `wasm/abi.jsonl#trap-message-on-the-fuel-left`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030403000101071f0305616c6c6f63000004626f6f6d00010c747261705f6d65737361676500020a140305004180080b0300000b080003400c000b000b0b0100"
    },
    "calls": [{ "fn": "boom", "args": [1] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "trap" } }]
  }
}
```

<a id="abi.outside.over-maximum"></a>
**abi.outside.over-maximum** · MUST · rows — A call that needs more than the maximum traps.

<a id="abi.codes"></a>
**abi.codes** · MUST · rows — A library the host refuses, and a call that fails, is refused with a stable `code`; the message beside it is the host's own:

| key                | when                                                                                                                                                                                                                                                                      | answer             | example                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------- |
| `invalid`          | the library is not valid as shipped ([abi.library.valid](../common/abi.md#abi.library.valid))                                                                                                                                                                             | `invalid`          | `wasm/abi.jsonl#a-global-it-does-not-declare` |
| `imports-other`    | it imports anything but `env.memory` ([abi.imports.other-refused](#abi.imports.other-refused))                                                                                                                                                                            | `imports-other`    | `wasm/abi.jsonl#other-imports-refused`        |
| `no-memory`        | it does not import `env.memory` ([abi.imports.memory](../common/abi.md#abi.imports.memory))                                                                                                                                                                               | `no-memory`        | `wasm/abi.jsonl#env-memory-not-imported`      |
| `no-maximum`       | its `env.memory` declares no maximum ([abi.imports.no-maximum-refused](#abi.imports.no-maximum-refused))                                                                                                                                                                  | `no-maximum`       | `wasm/abi.jsonl#no-maximum-refused`           |
| `no-alloc`         | it exports no `alloc` ([abi.exports.no-alloc-refused](#abi.exports.no-alloc-refused))                                                                                                                                                                                     | `no-alloc`         | `wasm/abi.jsonl#no-alloc-refused`             |
| `host-name`        | it exports a name beginning `corbits_` ([abi.exports.host-names](#abi.exports.host-names))                                                                                                                                                                                | `host-name`        | `wasm/abi.jsonl#host-names-refused`           |
| `unmeterable`      | it holds an instruction or encoding the meter cannot read exactly ([abi.library.other-instruction](#abi.library.other-instruction), [abi.library.unread-encoding](#abi.library.unread-encoding)); the refusal says what was found, the opcode or the encoding, as `found` | `unmeterable`      | `wasm/abi.jsonl#metered-at-load`              |
| `unknown-function` | a call names a function the library does not offer, `alloc` and `trap_message` included ([abi.exports.own-names](../common/abi.md#abi.exports.own-names))                                                                                                                 | `unknown-function` |                                               |
| `trap`             | a call traps ([abi.trap.fails](#abi.trap.fails)); the refusal carries what `trap_message` answered as `said`, when it answered text ([abi.trap.message.read](#abi.trap.message.read))                                                                                     | `trap`             |                                               |
| `out-of-fuel`      | a call spends more than its fuel ([abi.fuel.exhausted](#abi.fuel.exhausted))                                                                                                                                                                                              | `out-of-fuel`      |                                               |

Example `wasm/abi.jsonl#a-trap-fails-the-call`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f63000004626f6f6d00010a0b0205004180080b0300000b0b0100"
    },
    "calls": [{ "fn": "boom", "args": [1] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "trap" } }]
  }
}
```

## sdk

<a id="sdk.workflow.step.input"></a>
**sdk.workflow.step.input** · MUST · rows — A step's `input` is a selector saying what it reads: `input` is the run's input, `steps.<id>.output` another step's output.

<a id="sdk.workflow.step.input.none"></a>
**sdk.workflow.step.input.none** · MUST · rows — A step with no `input` reads the run's input when it comes after no step.

<a id="sdk.workflow.step.input.one"></a>
**sdk.workflow.step.input.one** · MUST · rows — A step with no `input` reads the output of the one step it comes after when there is one (`run(translator, { after: ["draft"] })` reads the draft too).

<a id="sdk.workflow.output.every"></a>
**sdk.workflow.output.every** · MUST · rows — The run completes with every completed step's output by step id (`{ "draft": "...", "translate": "..." }`).

<a id="sdk.workflow.output.selector"></a>
**sdk.workflow.output.selector** · MUST · rows — The run completes with what the workflow's `output` selector reads, when it has one.

<a id="sdk.workflow.decision-data"></a>
**sdk.workflow.decision-data** · MUST · rows — A decision that needs no code (whether a step runs, which value a step reads) is data: a `when` and a selector, and a skip is recorded too ([step.skipped.records](../common/step.md#step.skipped.records)).

<a id="sdk.workflow.define.throws.id"></a>
**sdk.workflow.define.throws.id** · MUST · rows — Defining a workflow of steps throws before any run on an `id` that is not a name.

Example `workflow/stored/define.jsonl#defineworkflow-throws-on-a-workflow-id-the-director-s-ref-th`:

```json
{
  "given": {
    "workflow": { "id": "Plugin/review", "steps": { "a": { "compute": "a" } } },
    "registry": { "functions": { "a": { "fn": "const", "value": 1 } } }
  },
  "answer": { "refused": { "code": "id" } }
}
```

<a id="sdk.workflow.define.refuses"></a>
**sdk.workflow.define.refuses** · MUST · rows — Defining a workflow of steps throws before any run on each of these:

| key               | when                                                                                                                                                                                  | answer | example                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| `no-steps`        | no steps                                                                                                                                                                              | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-workflow-with-no-steps`                |
| `step-id`         | a step id that is not a protocol id                                                                                                                                                   | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-id-that-is-not-a-protocol-id`     |
| `no-kind`         | a step with none of `run`, `tool`, `call`, `send`, `receive`, `compute`, `map`, `loop`, `wait` and `race`                                                                             | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-with-none-of-run-tool-call-sen`   |
| `many-kinds`      | a step with more than one of them                                                                                                                                                     | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-with-more-than-one-of-run-tool`   |
| `names-none`      | an `after`, `onFailure` or `compensate` naming no step                                                                                                                                | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-compensate-naming-no-step`             |
| `names-itself`    | an `after`, `onFailure` or `compensate` naming the step itself                                                                                                                        | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-an-after-naming-the-step-itself`         |
| `both-handlers`   | a step that takes both `onFailure` and `compensate`                                                                                                                                   | throws | `workflow/stored/define.jsonl#a-step-routes-its-failure-once-it-has-failed-for-good-with-o`   |
| `cycle`           | steps waiting on each other in a cycle through what they read, `after`, `onFailure` and `compensate` (listed)                                                                         | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-steps-that-come-after-each-other-in-a`   |
| `after-no-input`  | several `after` steps and no `input`                                                                                                                                                  | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-that-comes-after-several-steps`   |
| `not-positive`    | a `retry.attempts`, `timeoutMs`, `scheduleToStartMs`, wait `forMs` or loop `maxIterations` that is not a positive integer                                                             | throws | `workflow/stored/define.jsonl#scheduletostartms-a-positive-integer-on-run-loop-and-a-map-s`   |
| `tool-unknown`    | a `tool` step naming none of `tools` when they are given: when given, every `tool` step must name one                                                                                 | throws | `workflow/stored/define.jsonl#a-tool-step-must-name-one-of-the-tools-when-they-are-given`     |
| `map-step-placed` | a map's step that takes `after`, `input`, `onFailure`, `compensate` or `when`                                                                                                         | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-map-s-step-that-takes-compensate`      |
| `map-step-race`   | a map's step that is a race                                                                                                                                                           | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-map-s-step-that-is-a-race`               |
| `map-concurrency` | a map's `concurrency` that is not a positive integer                                                                                                                                  | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-map-concurrency-that-is-not-a-posit`   |
| `map-tolerate`    | a map's `tolerate` that is not a whole number                                                                                                                                         | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-map-tolerate-that-is-not-a-whole-nu`   |
| `map-item-id`     | a step whose id is one of a map's item ids (`<map>-<n>`)                                                                                                                              | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-whose-id-is-one-of-a-map-s-ite`   |
| `race-few`        | a race of fewer than two racers                                                                                                                                                       | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-race-of-fewer-than-two-racers`           |
| `race-deadline`   | a race that takes `timeoutMs` or `retry`                                                                                                                                              | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-race-that-takes-timeoutms-race-a-wa`     |
| `racer-kind`      | a racer that is not a `run`, `tool`, `receive`, `loop` or `wait`                                                                                                                      | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-send-as-a-racer-which-like-a-call-a`     |
| `racer-placed`    | a racer that takes `after`, `input`, `onFailure`, `compensate` or `when`                                                                                                              | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-racer-that-takes-compensate`           |
| `racer-id`        | a racer id (`<race>-<name>`) that is not a protocol id or is a step's, another racer's or a map item's                                                                                | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-racer-whose-id-race-name-is-a-step`      |
| `race-winner`     | an `equals` of `steps.<race>.output.winner` with a literal that names none of its racers (`race.winner`)                                                                              | throws | `workflow/stored/race.jsonl#defineworkflow-refuses-a-comparison-of-a-race-s-winner-with`      |
| `path-form`       | a path in an `input`, a `when`, a wait's `until` or the workflow's `output`, nested ones too, that is not `input` or `steps.<id>.input`, `.output` or `.error`, each followed by keys | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-path-whose-root-is-neither-input-no`   |
| `path-no-step`    | such a path that reads no step                                                                                                                                                        | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-path-that-reads-a-step-there-is-not`   |
| `path-itself`     | such a path that reads the step itself                                                                                                                                                | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-path-that-reads-the-step-itself`       |
| `error-unhandled` | a path `steps.<id>.error`, read outside `firstOf`, of a step with neither `onFailure` nor `compensate`                                                                                | throws | `workflow/stored/presence.jsonl#defineworkflow-refuses-a-step-that-reads-the-error-of-a-step` |
| `never-runs`      | a step that can never run (`when-firstof.never-runs`)                                                                                                                                 | throws | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-that-can-never-run-a-handler-t`   |
| `output-absent`   | a workflow `output` that may read a value that is not there once the workflow completes (`when-firstof.output-absent`)                                                                | throws | `workflow/stored/define.jsonl#the-same-output-on-a-step-with-onfailure-still-needs-firstof`   |
| `selector-shape`  | a selector, a default input included, that the shape declared for the value it reads does not have (`selectors.shape`)                                                                | throws |                                                                                               |

Example `workflow/stored/define.jsonl#scheduletostartms-a-positive-integer-on-run-loop-and-a-map-s`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": { "one": { "run": "editor", "scheduleToStartMs": 0 } }
    },
    "registry": {
      "directors": [
        {
          "ref": "editor",
          "hash": "sha256-5d3c7748ad772fcd97d34b38119b76f0c6c47b6f7c5d5ff595e46910371a32e9"
        }
      ]
    }
  },
  "answer": { "refused": { "code": "count" } }
}
```

Why (`error-unhandled`): its failure fails the run, so nothing reads it.

<a id="sdk.workflow.define.child-hash"></a>
**sdk.workflow.define.child-hash** · MUST · rows — Each `child.spawned` of a workflow names the child's hash where it has one: a held director's own, or the one a named child's `hash` pins ([sdk.workflow.child.hash-pins](#sdk.workflow.child.hash-pins)).

Why: so a run kept on an old version ([director-version.in-flight.moves](node.md#director-version.in-flight.moves)) starts children of the versions it carries.

<a id="sdk.workflow.step.retry"></a>
**sdk.workflow.step.retry** · MUST · rows — `run`, `tool`, `call` and `send` also take `retry?: RetryPolicy`.

<a id="sdk.workflow.step.run"></a>
**sdk.workflow.step.run** · MUST · rows — `run(child, { returns?, pool?, pools?, scheduleToStartMs? })` is a child run, of a director the workflow holds or one named by its address (`children-by-name`).

<a id="sdk.workflow.step.run.spawns"></a>
**sdk.workflow.step.run.spawns** · MUST · rows — A `run` step appends `child.spawned` and issues nothing.

Why: starting the child is the node's duty ([child.duties.start](node.md#child.duties.start), `serveDuties`: the hub or a local runtime appends its `run.started`).

<a id="sdk.workflow.step.run.ended"></a>
**sdk.workflow.step.run.ended** · MUST · rows — On the child's end a `run` step appends `step.completed` with the child's output, or `step.failed` with the child's own `Failure`.

<a id="sdk.workflow.step.run.no-failure"></a>
**sdk.workflow.step.run.no-failure** · MUST · rows — A `run` step whose child reported no `Failure` fails with `code: "child-failed"` or `"child-cancelled"`.

<a id="sdk.workflow.step.tool"></a>
**sdk.workflow.step.tool** · MUST · rows — `tool(name, { returns? })` is a tool call: the step issues `tools.run` naming the tool, with the resolved input as its arguments and no grants.

<a id="sdk.workflow.step.tool.non-object"></a>
**sdk.workflow.step.tool.non-object** · MUST · rows — A `tool` step passes a non-object input as `{ input }`.

<a id="sdk.workflow.step.tool.no-access"></a>
**sdk.workflow.step.tool.no-access** · MUST · rows — No `access.decide` comes before a `tool` step's `tools.run`.

<a id="sdk.workflow.step.tool.output"></a>
**sdk.workflow.step.tool.output** · MUST · rows — The tool's content is the `tool` step's output.

<a id="sdk.workflow.step.tool.error"></a>
**sdk.workflow.step.tool.error** · MUST · rows — An error result fails the `tool` step (`code: "tool-error"`, quoting the tool). The failure keeps the `retryable` and `retryAfterMs` of the result's `error`.

<a id="sdk.workflow.step.compute"></a>
**sdk.workflow.step.compute** · MUST · rows — `compute(fn, { returns? })` is a function of the step's input.

<a id="sdk.workflow.step.compute.inside-decide"></a>
**sdk.workflow.step.compute.inside-decide** · MUST · rows — A `compute` runs inside `decide`: the step appends `step.started` and then `step.completed` with what `fn` returns (null for nothing) in the batch that starts it, with no intent ([step.one-batch](director.md#step.one-batch)).

<a id="sdk.workflow.step.compute.throws"></a>
**sdk.workflow.step.compute.throws** · MUST · rows — A `compute` that throws fails the step for good with `code: "compute-function"`, quoting it.

Why: trying again would answer the same.

<a id="sdk.workflow.step.loop"></a>
**sdk.workflow.step.loop** · MUST · rows — `loop(body, { while, carry?, maxIterations, pool?, pools?, scheduleToStartMs? })` is repeated child runs of `body`, held or named.

<a id="sdk.workflow.step.loop.address"></a>
**sdk.workflow.step.loop.address** · MUST · rows — Every iteration of a loop goes to the address the first went to.

<a id="sdk.workflow.step.loop.while"></a>
**sdk.workflow.step.loop.while** · MUST · rows — After each iteration `while(context)` says whether to run another.

<a id="sdk.workflow.step.loop.carry"></a>
**sdk.workflow.step.loop.carry** · MUST · rows — After each iteration `carry(context)` makes the next iteration's input, the iteration's output when `carry` is left out.

<a id="sdk.workflow.step.loop.throws"></a>
**sdk.workflow.step.loop.throws** · MUST · rows — `while` and `carry` are functions; one that throws fails the step with `code: "loop-function"`.

<a id="sdk.workflow.step.loop.completes"></a>
**sdk.workflow.step.loop.completes** · MUST · rows — The loop completes with `{ iterations, input, output }`, the last iteration's input and output.

<a id="sdk.workflow.step.loop.exhausted"></a>
**sdk.workflow.step.loop.exhausted** · MUST · rows — The loop fails with `code: "loop-exhausted"` when `while` still holds after `maxIterations`.

<a id="sdk.workflow.step.map"></a>
**sdk.workflow.step.map** · MUST · rows — `map(step, { concurrency?, tolerate? })` is one step per item of the list its input reads, known only when the run is.

<a id="sdk.workflow.step.map.item"></a>
**sdk.workflow.step.map.item** · MUST · rows — Item `n` (from 0) of a map is the step `<map>-<n>`, an ordinary step with its own events, reading the item.

<a id="sdk.workflow.step.map.item.kind"></a>
**sdk.workflow.step.map.item.kind** · MUST · rows — A map's step is any step but a map or a race.

Example `workflow/stored/load.jsonl#a-map-of-a-map`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": { "a": { "map": { "map": { "tool": "t" } } } }
    }
  },
  "answer": { "refused": { "code": "kind" } }
}
```

<a id="sdk.workflow.step.map.concurrency"></a>
**sdk.workflow.step.map.concurrency** · MUST · rows — At most `concurrency` items (default: all) of a map are running or waiting on a retry at once, started in the list's order.

<a id="sdk.workflow.step.map.completes"></a>
**sdk.workflow.step.map.completes** · MUST · rows — The map completes with the items' outputs in the list's order once every item has settled.

<a id="sdk.workflow.step.map.tolerate"></a>
**sdk.workflow.step.map.tolerate** · MUST · rows — Up to `tolerate` items (default 0) of a map may fail, each reading null in the map's output.

<a id="sdk.workflow.step.map.fails.no-start"></a>
**sdk.workflow.step.map.fails.no-start** · MUST · rows — Once more than `tolerate` items of a map have failed, no item starts.

<a id="sdk.workflow.step.map.fails"></a>
**sdk.workflow.step.map.fails** · MUST · rows — Once the running items settle (none is cancelled for it), a map more than `tolerate` of whose items failed fails for good with the failure of the first failed item in the list's order, its message naming the item.

<a id="sdk.workflow.step.map.not-list"></a>
**sdk.workflow.step.map.not-list** · MUST · rows — A map's input that is not a list fails it for good with `code: "invalid-input"`.

<a id="sdk.workflow.step.send"></a>
**sdk.workflow.step.send** · MUST · rows — `send(to, { subject? })` issues `messaging.send` to `to` with the input (if any) as the payload.

<a id="sdk.workflow.step.send.no-input"></a>
**sdk.workflow.step.send.no-input** · MUST · rows — A send with no `input` sends none.

<a id="sdk.workflow.step.wait"></a>
**sdk.workflow.step.wait** · MUST · rows — `wait({ forMs } | { until })` completes with its input as its output once the time comes: `forMs` after it starts, or at the `IsoTime` the `until` selector reads.

<a id="sdk.workflow.step.wait.past"></a>
**sdk.workflow.step.wait.past** · MUST · rows — A wait's time already past is due at once.

<a id="sdk.workflow.step.wait.timer"></a>
**sdk.workflow.step.wait.timer** · MUST · rows — A wait sets a timer and completes on its `input.timer`; the node fires it ([timer.fires](node.md#timer.fires)).

<a id="sdk.workflow.step.wait.until-no-time"></a>
**sdk.workflow.step.wait.until-no-time** · MUST · rows — An `until` that does not read an `IsoTime` of a day there is (a string in UTC, `2026-11-24T10:00:00Z`: no date alone, no offset) fails the wait for good with `code: "invalid-input"`.

<a id="sdk.workflow.child.named"></a>
**sdk.workflow.child.named** · MUST · rows — A named child is not in the workflow's `directors` ([director.unheld.not-listed](director.md#director.unheld.not-listed), [director.unheld.served](node.md#director.unheld.served)), and the workflow needs none of its code.

<a id="sdk.workflow.child.hash-pins"></a>
**sdk.workflow.child.hash-pins** · MUST · rows — `hash` pins a named child's version, as a held one's own hash does ([sdk.workflow.define.child-hash](#sdk.workflow.define.child-hash)).

<a id="sdk.workflow.child.start-deadline"></a>
**sdk.workflow.child.start-deadline** · MUST · rows — `scheduleToStartMs`, a positive integer on `run`, `loop` and a map's step, bounds how long each child's work (each attempt, each iteration) may wait for an executor, its start or later ([run.unserved.bound](../common/run.md#run.unserved.bound), [child.owed.unserved](node.md#child.owed.unserved)).

Example `workflow/stored/define.jsonl#scheduletostartms-a-positive-integer-on-run-loop-and-a-map-s`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": { "one": { "run": "editor", "scheduleToStartMs": 0 } }
    },
    "registry": {
      "directors": [
        {
          "ref": "editor",
          "hash": "sha256-5d3c7748ad772fcd97d34b38119b76f0c6c47b6f7c5d5ff595e46910371a32e9"
        }
      ]
    }
  },
  "answer": { "refused": { "code": "count" } }
}
```

<a id="sdk.workflow.child.start-deadline.fails"></a>
**sdk.workflow.child.start-deadline.fails** · MUST · rows — When the node fails a child whose work no executor takes up in that time ([run.unserved.code.not-taken](node.md#run.unserved.code.not-taken), [run.unserved.code.taken](node.md#run.unserved.code.taken)), the step fails, or retries, as for any other failed child.

<a id="sdk.workflow.child.address"></a>
**sdk.workflow.child.address** · MUST · rows — `pool`, which places the child, and a named child's `ref`, is a name or a selector read as the step starts (`from("input.board")`).

<a id="sdk.workflow.child.asked.name"></a>
**sdk.workflow.child.asked.name** · MUST · rows — Where the child goes decides what is asked of access first: written as a name, the definition fixes it, and nothing is asked.

<a id="sdk.workflow.child.asked.declared"></a>
**sdk.workflow.child.asked.declared** · MUST · rows — Where the child goes read by a selector that is among those the step declares (`pools: [...]`, `refs: [...]`), nothing is asked of access.

<a id="sdk.workflow.child.asked.outside"></a>
**sdk.workflow.child.asked.outside** · MUST · rows — Where the child goes read by a selector outside those the step declares, the step fails for good with `code: "pool-not-declared"` or `"ref-not-declared"`, and no port is called and no child started.

<a id="sdk.workflow.child.asked.undeclared"></a>
**sdk.workflow.child.asked.undeclared** · MUST · rows — Where the child goes read by a selector the step declares nothing for, the workflow asks `access.decide` once before the child starts, and the allowing outcome is the `child.spawned`'s cause.

<a id="sdk.workflow.child.asked.deny"></a>
**sdk.workflow.child.asked.deny** · MUST · rows — `deny` fails the step for good with `code: "access-denied"`, its message the director's word and the reason.

<a id="sdk.workflow.child.asked.ask"></a>
**sdk.workflow.child.asked.ask** · MUST · rows — `ask` opens an approval gate holding the step, `approval-<step>-<attempt>`, and its approving answer causes the `child.spawned`.

<a id="sdk.workflow.child.asked.declined"></a>
**sdk.workflow.child.asked.declined** · MUST · rows — A declined answer to the approval gate is a deny.

<a id="sdk.workflow.child.address.unresolved"></a>
**sdk.workflow.child.address.unresolved** · MUST · rows — A selector that reads nothing, or reads what is no name, fails the step for good with `code: "invalid-input"`.

<a id="sdk.workflow.child.address.refused"></a>
**sdk.workflow.child.address.refused** · MUST · rows — A literal that is no name, or a declared set beside a literal, is refused when the workflow is defined.

Example `workflow/stored/define.jsonl#defineworkflow-refuses-a-literal-address-that-is-no-name-and`:

```json
{
  "given": {
    "workflow": {
      "id": "bad",
      "steps": { "s": { "run": "board/review", "pool": "GPU" } }
    },
    "registry": { "directors": [{ "ref": "board/review" }] }
  },
  "answer": { "refused": { "code": "address" } }
}
```

<a id="sdk.workflow.child.asked.request"></a>
**sdk.workflow.child.asked.request** · MUST · rows — The request to `access.decide` is in these words (with no access port, [port.access.default](node.md#port.access.default)):

| field      | value                                                    |
| ---------- | -------------------------------------------------------- |
| `agent`    | `workflow:<WorkflowSpec.id>`                             |
| `action`   | `director:<ref>`, or `director:<ref>@<pool>` with a pool |
| `resource` | `run:<runId>`, the parent's                              |
| `context`  | `{ stepId, ref, pool? }`                                 |

<a id="sdk.workflow.when.true"></a>
**sdk.workflow.when.true** · MUST · rows — `when` makes a step conditional: once the step is ready its `when` is read, and must read `true` or `false`; true starts the step.

<a id="sdk.workflow.when.false"></a>
**sdk.workflow.when.false** · MUST · rows — A `when` that reads false appends `step.skipped { stepId }` ([step.skipped.without-by](director.md#step.skipped.without-by)) and the step never runs.

<a id="sdk.workflow.when.invalid"></a>
**sdk.workflow.when.invalid** · MUST · rows — A `when` that reads anything else, or a `when` that does not resolve, fails the step for good with `code: "invalid-when"`.

<a id="sdk.workflow.when.comes-after"></a>
**sdk.workflow.when.comes-after** · MUST · rows — A step comes after every step it reads and every step written in its `after`, and waits until all of them have settled.

<a id="sdk.workflow.when.settled"></a>
**sdk.workflow.when.settled** · MUST · rows — A step has settled once it completed, was skipped, or failed for good and was routed by `onFailure` or `compensate`; a failure with neither fails the run, so nothing after it decides.

<a id="sdk.workflow.when.skipped"></a>
**sdk.workflow.when.skipped** · MUST · rows — Once they have settled the step is skipped, `step.skipped { stepId, by }` ([step.skipped.by](director.md#step.skipped.by)), in the first of these cases that holds; otherwise its `when` is read: The first case that applies answers.

| #   | key              | when                                                                                                                                                                                                 | answer                                                                           | example                                                                                    |
| --- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | `no-value`       | Something it reads (its `input`, its `when`, a wait's `until`, a race's racers' `until`s) has no value: a path outside `firstOf` whose step has none, or a `firstOf` none of whose operands has one. | skipped; `by` is the first step read with none, one that was lost (`lost`) first | `workflow/decide/order.jsonl#a-step-is-skipped-by-a-step-it-reads-that-has-no-value-1`     |
| 2   | `lost`           | A step it only comes after (written in its `after`, read by none of its selectors) was **lost** to a failure: it failed and routed to another step, or it was skipped `by` a step that was lost.     | skipped; `by` is that step                                                       | `workflow/decide/order.jsonl#a-step-after-a-step-that-failed-and-routed-to-its-handler-or` |
| 3   | `none-completed` | It only comes after one or more steps and none of them completed (one whose failure routed to this step counts as completed).                                                                        | skipped; `by` is the first                                                       | `workflow/decide/skip.jsonl#a-step-is-skipped-by-the-first-in-step-id-order-of-the-steps`  |
| 4   | `not-routed`     | It is named by some steps' `onFailure` or `compensate`, and once all of them have settled none routed to it.                                                                                         | skipped; `by` is the first                                                       | `workflow/decide/skip.jsonl#a-step-named-by-a-route-runs-only-when-routed-to-named-by-tw`  |

<a id="sdk.workflow.when.has-value"></a>
**sdk.workflow.when.has-value** · MUST · rows — A value is had per step, not per key: `steps.x.output` when x completed, `steps.x.error` when x failed, `steps.x.input` when x started; the run's `input` and a literal always.

<a id="sdk.workflow.when.missing-key"></a>
**sdk.workflow.when.missing-key** · MUST · rows — A key missing deeper than a step's output, error or input fails the step as it starts, with `code: "invalid-input"`.

Why: so no step starts with a missing input.

<a id="sdk.workflow.when.arm"></a>
**sdk.workflow.when.arm** · MUST · rows — Reading a step requires it and `after` only orders: one `when` at the head of an arm skips every step of the arm, whether it reads the arm or comes after it.

<a id="sdk.workflow.when.join"></a>
**sdk.workflow.when.join** · MUST · rows — The step where arms meet reads them through `firstOf`, which has a value on whichever arm ran (example `03-workflow-steps/06-a-branch`).

<a id="sdk.workflow.when.after-several"></a>
**sdk.workflow.when.after-several** · MUST · rows — A step after several runs once all of them have settled, none was lost to a failure, and at least one completed.

<a id="sdk.workflow.when.after-handler"></a>
**sdk.workflow.when.after-handler** · MUST · rows — A step after a step and its handler is skipped when the step failed (the step was lost); it reads `firstOf` the two instead.

<a id="sdk.workflow.when.first-of-default"></a>
**sdk.workflow.when.first-of-default** · MUST · rows — A literal in a `firstOf` is a default: `firstOf(from("steps.b.output"), literal(0))` reads 0 when b was skipped.

<a id="sdk.workflow.when.skip-completes"></a>
**sdk.workflow.when.skip-completes** · MUST · rows — A skip is recorded, not a failure: a run whose steps were skipped completes.

<a id="sdk.workflow.when.output.unresolved"></a>
**sdk.workflow.when.output.unresolved** · MUST · rows — An `output` that does not resolve when the run ends fails the run with `code: "invalid-output"`.

Why: Declaring the workflow's `output` is how a workflow turns "a step I needed was skipped" into a failure.

<a id="sdk.workflow.when.output.completed"></a>
**sdk.workflow.when.output.completed** · MUST · rows — Defining a workflow of steps works out which steps have completed once a run has:

| steps                                                                                                                                                                         | which                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| each step that always completes                                                                                                                                               | no `when`, no `onFailure`, nothing routing to it, all it reads so too, and of the steps it only comes after one at least so too, and none that a completed run may lose to a failure; a step with `compensate` is one, since its failure fails the run                              |
| one way per last step (one no step comes after, and not one that runs only once a step with `compensate` failed), that step and every step that has completed whenever it has | by the reasoning that refuses a step that can never run ([sdk.workflow.when.never-runs.holds](#sdk.workflow.when.never-runs.holds)): what it reads outside `firstOf` and what held for those, the step it handles the failure of, and what every step it only comes after agrees on |

Example `workflow/stored/presence.jsonl#defineworkflow-refuses-an-output-that-reads-outside-firstof`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "a": { "compute": "a", "when": { "literal": true } },
        "b": { "compute": "b", "when": { "literal": true } }
      },
      "output": { "from": "steps.a.output" }
    },
    "registry": {
      "functions": {
        "a": { "fn": "const", "value": 1 },
        "b": { "fn": "const", "value": 1 }
      }
    }
  },
  "answer": { "refused": { "code": "output-absent" } }
}
```

<a id="sdk.workflow.when.output.every-way"></a>
**sdk.workflow.when.output.every-way** · MUST · rows — What the `output` reads outside `firstOf` must have a value in every way, and each `firstOf` an operand that does.

Example `workflow/stored/define.jsonl#the-same-output-on-a-step-with-onfailure-still-needs-firstof`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "charge": { "tool": "h", "onFailure": "release" },
        "release": { "tool": "h", "input": { "from": "steps.charge.error" } },
        "ship": { "tool": "h", "after": ["charge"] }
      },
      "output": { "from": "steps.charge.output" }
    }
  },
  "answer": { "refused": { "code": "output-absent" } }
}
```

<a id="sdk.workflow.when.output.failure-names"></a>
**sdk.workflow.when.output.failure-names** · MUST · rows — The `invalid-output` failure names the first step the `output` reads that was skipped, and by what (`no output in steps.ship.output: ship was skipped by charge`, example `04-workflow-failure/05-what-the-workflow-must-produce`).

<a id="sdk.workflow.when.never-runs.holds"></a>
**sdk.workflow.when.never-runs.holds** · MUST · rows — Defining a workflow of steps works out what holds whenever a step runs:

| of                                   | what holds                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| its own `when`                       | if that compares one path with a string, number, boolean or null (`equals(from(p), literal(v))`, either way round, or a bare `from(p)`, which reads true) |
| each step it reads outside `firstOf` | that the step completed (its `output`) or failed (its `error`), and what held when that step started, its `when` too once it completed                    |
| the handler of one step              | that the step failed                                                                                                                                      |
| the steps it only comes after        | what all of them agree on                                                                                                                                 |

Example `workflow/stored/presence.jsonl#defineworkflow-accepts-a-step-that-needs-two-paths-to-read-t`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "a": { "compute": "a", "when": { "from": "input.a" } },
        "b": { "compute": "b", "when": { "from": "input.b" } },
        "j": {
          "compute": "j",
          "input": {
            "list": [{ "from": "steps.a.output" }, { "from": "steps.b.output" }]
          }
        }
      }
    },
    "registry": {
      "functions": {
        "a": { "fn": "const", "value": 1 },
        "b": { "fn": "const", "value": 1 },
        "j": { "fn": "const", "value": 1 }
      }
    }
  },
  "answer": { "ref": "w" }
}
```

<a id="sdk.workflow.when.never-runs.contradiction"></a>
**sdk.workflow.when.never-runs.contradiction** · MUST · rows — A step that needs one path to read two different values, or one step both to have completed and to have failed, is refused, naming the first such step in the workflow's order.

Example `workflow/stored/presence.jsonl#defineworkflow-refuses-a-step-that-reads-both-a-step-s-outpu`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "a": { "compute": "a", "onFailure": "h" },
        "h": { "compute": "h", "input": { "from": "steps.a.error" } },
        "j": {
          "compute": "j",
          "input": {
            "list": [{ "from": "steps.a.output" }, { "from": "steps.a.error" }]
          }
        }
      }
    },
    "registry": {
      "functions": {
        "a": { "fn": "const", "value": 1 },
        "h": { "fn": "const", "value": 1 },
        "j": { "fn": "const", "value": 1 }
      }
    }
  },
  "answer": { "refused": { "code": "never-runs" } }
}
```

<a id="sdk.workflow.when.never-runs.partial"></a>
**sdk.workflow.when.never-runs.partial** · MUST · rows — The refusal is partial: nothing else is taken to exclude anything, so each of these still gives a recorded skip and a run that completes:

| not taken to exclude                                     |
| -------------------------------------------------------- |
| arms decided by two different steps                      |
| a `when` that compares objects or is written another way |
| the same value read through two paths                    |
| an arm read only through its `input`                     |

<a id="sdk.workflow.race.racer"></a>
**sdk.workflow.race.racer** · MUST · rows — A racer is a `run`, a `tool`, a `receive`, a `loop` or a `wait`, things that wait for something outside the run.

Example `workflow/stored/race.jsonl#defineworkflow-refuses-a-send-as-a-racer-which-like-a-call-a`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": { "a": { "send": "pat" }, "b": { "wait": { "forMs": 1000 } } }
        }
      }
    }
  },
  "answer": { "refused": { "code": "kind" } }
}
```

<a id="sdk.workflow.race.racer.takes"></a>
**sdk.workflow.race.racer.takes** · MUST · rows — A racer takes `timeoutMs`, a `run` or a `tool` also `retry`, and nothing that places a step.

Example `workflow/stored/race.jsonl#a-racer-takes-retry-and-timeoutms-and-nothing-that-places-a`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": {
            "a": { "tool": "ask", "when": { "literal": true } },
            "b": { "wait": { "forMs": 1000 } }
          }
        }
      }
    }
  },
  "answer": { "refused": { "code": "placement" } }
}
```

<a id="sdk.workflow.race.racer.input"></a>
**sdk.workflow.race.racer.input** · MUST · rows — A racer reads the race's input.

<a id="sdk.workflow.race.not-racers"></a>
**sdk.workflow.race.not-racers** · MUST · rows — A `call` or a `send` acts and cannot be unsent once it is cancelled, a `compute` settles as it starts, and a `map` or a `race` holds steps of its own: none of them races.

Example `workflow/stored/race.jsonl#defineworkflow-refuses-a-send-as-a-racer-which-like-a-call-a`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": { "a": { "send": "pat" }, "b": { "wait": { "forMs": 1000 } } }
        }
      }
    }
  },
  "answer": { "refused": { "code": "kind" } }
}
```

<a id="sdk.workflow.race.ids"></a>
**sdk.workflow.race.ids** · MUST · rows — Each racer is a step in the log, `<race>-<name>`, as a map's item is, with its own events.

<a id="sdk.workflow.race.ids.unread"></a>
**sdk.workflow.race.ids.unread** · MUST · rows — A step cannot read a racer.

Example `workflow/stored/race.jsonl#defineworkflow-refuses-a-path-that-reads-a-racer-which-is-no`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": { "a": { "tool": "ask" }, "b": { "wait": { "forMs": 1000 } } }
        },
        "n": { "send": "pat", "input": { "from": "steps.r-a.output" } }
      }
    }
  },
  "answer": { "refused": { "code": "path" } }
}
```

<a id="sdk.workflow.race.until"></a>
**sdk.workflow.race.until** · MUST · rows — A racer wait's `until` is one of the race's selectors, so the race comes after what it reads.

<a id="sdk.workflow.race.start.order"></a>
**sdk.workflow.race.start.order** · MUST · rows — When the race starts, its racers that wait (`receive`, `wait`) start in the order of their names, then, unless one of those settled as it started (a receive that finds its input), those that act (`run`, `tool`, `loop`).

Why: Nothing is asked of a port for a race already decided.

<a id="sdk.workflow.race.decide.first"></a>
**sdk.workflow.race.decide.first** · MUST · rows — The first racer in log order to complete, or to fail for good, decides the race, in the decision that settled it; of a parked run ([sdk.workflow.changed.begins-nothing](#sdk.workflow.changed.begins-nothing)), in the decision that lets it go on.

<a id="sdk.workflow.race.decide.retry-live"></a>
**sdk.workflow.race.decide.retry-live** · MUST · rows — A racer waiting on a retry is still live.

<a id="sdk.workflow.race.decide.completed"></a>
**sdk.workflow.race.decide.completed** · MUST · rows — When the deciding racer completed, the race completes with `{ winner, output }`, the racer's name and its output.

<a id="sdk.workflow.race.decide.failed"></a>
**sdk.workflow.race.decide.failed** · MUST · rows — When the deciding racer failed, the race fails with its error, the message `step <id>: racer <name> failed: ...`, through the race's own `onFailure`.

<a id="sdk.workflow.race.losers.released"></a>
**sdk.workflow.race.losers.released** · MUST · rows — In the deciding decision every other live racer is cancelled: what it waits on is released as `timeoutMs` releases it (its child asked to stop, its gate cleared, its awaited input abandoned, its wait, retry and deadline timers cleared).

<a id="sdk.workflow.race.losers.recorded"></a>
**sdk.workflow.race.losers.recorded** · MUST · rows — A cancelled racer is recorded `cancel.propagated { stepId, by }`, `by` the winner; its phase is `cancelled` ([run.stop.by-racer](../common/run.md#run.stop.by-racer)).

<a id="sdk.workflow.race.losers.late-outcome"></a>
**sdk.workflow.race.losers.late-outcome** · MUST · rows — A tool call already issued is not unsent: its outcome is recorded and decides nothing, so a tool that acts may still land after its racer was cancelled. Race a tool that asks.

<a id="sdk.workflow.race.output"></a>
**sdk.workflow.race.output** · MUST · rows — The race's output is declared `{ winner, output }`.

Example `workflow/stored/race.jsonl#defineworkflow-refuses-a-path-into-a-race-s-output-that-is-n`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": { "a": { "tool": "ask" }, "b": { "wait": { "forMs": 1000 } } }
        },
        "n": { "send": "pat", "input": { "from": "steps.r.output.winer" } }
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="sdk.workflow.race.output.refused"></a>
**sdk.workflow.race.output.refused** · MUST · rows — A path into the race's output that is not there is refused, and so is a comparison with a name no racer has.

Example `workflow/stored/race.jsonl#defineworkflow-refuses-a-comparison-of-a-race-s-winner-with`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "r": {
          "race": { "a": { "tool": "ask" }, "b": { "wait": { "forMs": 1000 } } }
        },
        "n": {
          "send": "pat",
          "when": {
            "equals": [{ "from": "steps.r.output.winner" }, { "literal": "aa" }]
          }
        }
      }
    }
  },
  "answer": { "refused": { "code": "winner" } }
}
```

<a id="sdk.workflow.selectors.first-of"></a>
**sdk.workflow.selectors.first-of** · MUST · rows — `firstOf` reads the first of its operands that has a value (null is one), in the order listed, once all have settled.

<a id="sdk.workflow.selectors.error"></a>
**sdk.workflow.selectors.error** · MUST · rows — `steps.<id>.error` is that step's `Failure` once it has failed (a step that `onFailure` routes to reads why).

Example `workflow/stored/define.jsonl#a-step-routed-to-reads-the-input-and-error-of-the-step-routi`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "a": { "tool": "h" },
        "b": { "tool": "h", "after": ["a"], "onFailure": "c" },
        "c": {
          "tool": "h",
          "input": {
            "list": [
              { "from": "steps.b.input" },
              { "from": "steps.b.error.message" },
              { "from": "steps.a.output" },
              { "from": "input" }
            ]
          }
        }
      }
    }
  },
  "answer": { "ref": "w" }
}
```

<a id="sdk.workflow.selectors.input-unresolved"></a>
**sdk.workflow.selectors.input-unresolved** · MUST · rows — A step's `input` that does not resolve at run time fails it for good with `code: "invalid-input"`, saying which part is missing.

<a id="sdk.workflow.selectors.shape.undeclared"></a>
**sdk.workflow.selectors.shape.undeclared** · MUST · rows — A value no shape declares (an agent's reply with no `returns`, a compute with none) is not checked, and a path into it that does not resolve fails the step when it runs.

<a id="sdk.workflow.running.order"></a>
**sdk.workflow.running.order** · MUST · rows — Whatever the log records of a definition's keyed parts follows ascending code-unit order of their keys, never the order they are written in:

| what follows the order of keys                                   |
| ---------------------------------------------------------------- |
| the order steps ready together start in                          |
| a race's racers                                                  |
| the order `after` and routes are read in (so the `by` of a skip) |
| the failed step `run.failed` takes its error from                |
| the step an arriving input goes to                               |
| the modules `director.resolved` declares                         |
| the keys of an `object` selector's value                         |

Example `workflow/stored/define.jsonl#steps-ready-together-start-in-ascending-code-unit-order-of-t`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "2": { "compute": "2" },
        "10": { "compute": "10" },
        "a": { "compute": "a" },
        "b": { "compute": "b" }
      }
    },
    "registry": {
      "functions": {
        "2": { "fn": "fail", "message": "not called on this row" },
        "10": { "fn": "fail", "message": "not called on this row" },
        "a": { "fn": "fail", "message": "not called on this row" },
        "b": { "fn": "fail", "message": "not called on this row" }
      }
    }
  },
  "answer": { "ref": "w" }
}
```

Why: so two definitions with one hash write one log.

<a id="sdk.workflow.running.order.code-unit"></a>
**sdk.workflow.running.order.code-unit** · MUST · rows — `"10"` comes before `"2"`, and both before `"b"`.

Example `workflow/stored/define.jsonl#steps-ready-together-start-in-ascending-code-unit-order-of-t`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "2": { "compute": "2" },
        "10": { "compute": "10" },
        "a": { "compute": "a" },
        "b": { "compute": "b" }
      }
    },
    "registry": {
      "functions": {
        "2": { "fn": "fail", "message": "not called on this row" },
        "10": { "fn": "fail", "message": "not called on this row" },
        "a": { "fn": "fail", "message": "not called on this row" },
        "b": { "fn": "fail", "message": "not called on this row" }
      }
    }
  },
  "answer": { "ref": "w" }
}
```

<a id="sdk.workflow.running.decision"></a>
**sdk.workflow.running.decision** · MUST · rows — Everything a decision readies starts in that decision.

<a id="sdk.workflow.running.decision.settles"></a>
**sdk.workflow.running.decision.settles** · MUST · rows — A step that settles as it starts (a `compute`, a skip, a receive that finds its input, a step whose input does not resolve) readies the steps after it at once, wherever they are declared.

<a id="sdk.workflow.running.retry.schedules"></a>
**sdk.workflow.running.retry.schedules** · MUST · rows — `retry: { attempts, backoffMs }` on a step appends `step.failed`, `timer.set` and `step.attemptScheduled` naming that timer.

<a id="sdk.workflow.running.retry.due"></a>
**sdk.workflow.running.retry.due** · MUST · rows — The retry timer is due `backoffMs` doubled for each failure before it, or the failure's `retryAfterMs` when that is longer, and never more than a day out (a Failure's `retryAfterMs` is at most a day, [run.failure.retry-after](../common/run.md#run.failure.retry-after)).

<a id="sdk.workflow.running.retry.next"></a>
**sdk.workflow.running.retry.next** · MUST · rows — The node fires the retry timer, and the `input.timer` moves the step to `pending`, from which it starts its next attempt.

<a id="sdk.workflow.running.retry.not-retryable"></a>
**sdk.workflow.running.retry.not-retryable** · MUST · rows — A failure marked `retryable: false` is not retried: it fails the step for good, through `onFailure`, as when no attempts are left.

<a id="sdk.workflow.running.timeout.timer"></a>
**sdk.workflow.running.timeout.timer** · MUST · rows — `timeoutMs` is a deadline on each attempt: the step sets a timer (`timer.set`, [timer.deadline](director.md#timer.deadline)) when the attempt starts and clears it (`timer.cleared`) when the attempt settles.

<a id="sdk.workflow.running.timeout.releases"></a>
**sdk.workflow.running.timeout.releases** · MUST · rows — If the deadline timer fires first, what the attempt waits on is released (its live child gets `child.cancelRequested`, its open gate `gate.cleared`, an answer to it is then refused).

<a id="sdk.workflow.running.timeout.fails"></a>
**sdk.workflow.running.timeout.fails** · MUST · rows — If the deadline timer fires first, the attempt fails with `code: "timeout"`, through `retry` and `onFailure` like any failure.

<a id="sdk.workflow.running.timeout.late-call"></a>
**sdk.workflow.running.timeout.late-call** · MUST · rows — A call still in flight answers into a step that has moved on, and is ignored.

<a id="sdk.workflow.running.route.on-failure"></a>
**sdk.workflow.running.route.on-failure** · MUST · rows — With `onFailure` the step it names stands in: the failure is handled and the run goes on and may complete; a step after both reads `firstOf` the two.

<a id="sdk.workflow.running.route.event"></a>
**sdk.workflow.running.route.event** · MUST · rows — With `onFailure` or `compensate` the event is `step.failed { routedTo }`, steps behind the failed step are skipped, and steps after the named step run.

<a id="sdk.workflow.running.compensate.never-completed"></a>
**sdk.workflow.running.compensate.never-completed** · MUST · rows — A step that runs only once a compensated step failed is never part of a completed run.

Example `workflow/stored/define.jsonl#a-workflow-s-output-cannot-rest-on-a-compensation-which-runs`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "charge": { "tool": "h", "compensate": "release" },
        "release": { "tool": "h", "input": { "from": "steps.charge.error" } },
        "ship": { "tool": "h", "after": ["charge"] }
      },
      "output": { "from": "steps.release.output" }
    }
  },
  "answer": { "refused": { "code": "output-absent" } }
}
```

<a id="sdk.workflow.running.compensate.output"></a>
**sdk.workflow.running.compensate.output** · MUST · rows — A workflow's `output` reads a step with `compensate`, and what comes after it, with no `firstOf`, and never rests on its compensation.

Example `workflow/stored/define.jsonl#a-workflow-s-output-reads-a-compensated-step-and-what-comes`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "charge": { "tool": "h", "compensate": "release" },
        "release": { "tool": "h", "input": { "from": "steps.charge.error" } },
        "ship": { "tool": "h", "after": ["charge"] }
      },
      "output": { "from": "steps.charge.output" }
    }
  },
  "answer": { "ref": "w" }
}
```

<a id="sdk.workflow.running.throw"></a>
**sdk.workflow.running.throw** · MUST · rows — A step that throws (a `compute`) raises a new failure; it is not the way to keep an old one.

<a id="sdk.workflow.running.end.completes"></a>
**sdk.workflow.running.end.completes** · MUST · rows — The run completes once no step can move, with its `output`.

<a id="sdk.workflow.running.end.fails"></a>
**sdk.workflow.running.end.fails** · MUST · rows — Otherwise the run fails with the error of the first step, in step-id order, that:

| key               | when                                                                                                            | answer                       | example                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------- |
| `no-route`        | failed for good with no route                                                                                   | the run fails with its error | `workflow/decide/order.jsonl#the-first-failed-step-by-id-gives-the-run-its-error`        |
| `compensated`     | was routed by `compensate`                                                                                      | the run fails with its error |                                                                                          |
| `handler-skipped` | whose failure routed by `onFailure` to a step that was skipped                                                  | the run fails with its error | `workflow/decide/skip.jsonl#a-failure-routed-to-a-handler-that-is-skipped-fails-the-run` |
| `handler-gone`    | whose failure was routed, under another version, to a step that never began and that the workflow does not have | the run fails with its error | `workflow/decide/changed.jsonl#a-failure-routed-to-a-step-that-is-gone`                  |

<a id="sdk.workflow.running.route.only-routed"></a>
**sdk.workflow.running.route.only-routed** · MUST · rows — A step named by a route runs only when routed to, so one cleanup step cannot also come after another step's handler: write one per chain, or name it from several steps.

<a id="sdk.workflow.running.cancel"></a>
**sdk.workflow.running.cancel** · MUST · rows — On `input.cancel` a workflow appends `cancel.propagated` (with no `by`) for every running step, racers included, and nothing else; the node cancels every live child once the run has ended ([child.duties.cancel](node.md#child.duties.cancel)).

Why: The node cancels every live child once the run has ended ([child.duties.cancel](node.md#child.duties.cancel)).

<a id="sdk.workflow.changed.parks"></a>
**sdk.workflow.changed.parks** · MUST · rows — A run is parked when a decision finds another director hash than before, the workflow does not take that one over, and the log holds a step the workflow has not, or one under way of another kind there.

Why: a hash changes with a prompt or the text of a function, so a gate at every change would be approved unread. A node that holds the old version goes on under it ([director-version.in-flight.moves](node.md#director-version.in-flight.moves)), and nothing parks.

<a id="sdk.workflow.changed.unasked"></a>
**sdk.workflow.changed.unasked** · MUST · rows — Under any other change of hash, and under a workflow that takes over the hash before, a run goes on under the new workflow as one approved does ([sdk.workflow.changed.approved](#sdk.workflow.changed.approved)), with no gate: `director.resolved` is the record.

<a id="sdk.workflow.changed.judged"></a>
**sdk.workflow.changed.judged** · MUST · rows — The log is held against the workflow once what the cause means is booked, so a step that the cause settled is no longer under way.

<a id="sdk.workflow.changed.kind"></a>
**sdk.workflow.changed.kind** · MUST · rows — A step under way was begun as what its attempt has issued shows, and is of another kind where the workflow gives it none of the kinds beside that:

| issued by the attempt         | begun as        |
| ----------------------------- | --------------- |
| `tools.run`                   | `tool`          |
| `messaging.send`              | `send`          |
| a module's op                 | `call`          |
| `access.decide`, or a child   | `run` or `loop` |
| the wait for a module's input | `receive`       |
| a wait's timer                | `wait`          |
| none of these                 | `map` or `race` |

Why: the log holds no kind. The two of a pair issue the same, so a change between them asks nobody. A step that waits for its next attempt is not under way.

<a id="sdk.workflow.changed.parks.order"></a>
**sdk.workflow.changed.parks.order** · MUST · rows — The decision that parks a run books what its cause means first, and opens the gate last.

<a id="sdk.workflow.changed.gate"></a>
**sdk.workflow.changed.gate** · MUST · rows — A parked run waits at the gate `workflow-changed-<k>`, an approval, `k` the number of `director.resolved` in the log that record another hash than the one before, those that asked nobody too.

Why: an answer meant for an earlier change then names a gate that is not open, and changes nothing.

<a id="sdk.workflow.changed.gate.at"></a>
**sdk.workflow.changed.gate.at** · MUST · rows — The decision that parks is the one at whose head the last such `director.resolved` stands: after its cause, and before what it writes.

Why: a later decision is under a hash that was judged already.

<a id="sdk.workflow.changed.gate.request"></a>
**sdk.workflow.changed.gate.request** · MUST · rows — The gate's request is `{ problem: { why: "version", stepsNoLongerThere, stepsOfAnotherKind } }`: steps in the log that the workflow lacks, and those under way of another kind there. Its `parked` ([gate.parked](director.md#gate.parked)) names in `wentOnHash` where the run comes from.

<a id="sdk.workflow.changed.gate.steps"></a>
**sdk.workflow.changed.gate.steps** · MUST · rows — `stepsNoLongerThere` and `stepsOfAnotherKind` are each in ascending code-unit order, and `[]` when there is none.

<a id="sdk.workflow.changed.books"></a>
**sdk.workflow.changed.books** · MUST · rows — A parked run books what comes: a step settles, by its `retry` and its routes under the new workflow, a timer that fires is recorded, and an input is kept for the step that will take it.

Why: what was begun before the change goes on outside the run, and its answer comes once.

<a id="sdk.workflow.changed.begins-nothing"></a>
**sdk.workflow.changed.begins-nothing** · MUST · rows — A parked run begins nothing: a next attempt, a child that access allowed, a loop's next iteration and what follows a step wait, and so does a map or a race that its steps have decided.

<a id="sdk.workflow.changed.settles"></a>
**sdk.workflow.changed.settles** · MUST · rows — An answer finds the step that asked for it by the log alone, whatever the workflow now says the step is. A step the workflow no longer has is settled so too, with no retry and no route.

<a id="sdk.workflow.changed.approved"></a>
**sdk.workflow.changed.approved** · MUST · rows — Approved, a run goes on under the workflow it is resolved to ([exec.resolve](executor.md#exec.resolve)): the gate is cleared, and what was booked and not begun is begun, `receive`s first and the rest in step-id order, then what is ready.

<a id="sdk.workflow.changed.stands"></a>
**sdk.workflow.changed.stands** · MUST · rows — What becomes of each step of a run that goes on under another workflow:

| key                | when                                   | answer                                                                                                                                                                                                                 | example                                                                       |
| ------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `not-begun`        | a step not begun                       | the new workflow says whether and how it begins, though steps after it are done                                                                                                                                        | `workflow/decide/changed.jsonl#a-step-not-begun-is-begun-as-it-is-now`        |
| `under-way`        | a step under way                       | its input, its deadline and what it issued stand; what comes settles it as the new workflow says of it: its `retry`, its route, its `returns`, what a `receive` takes (an input kept, first), whether a `loop` goes on | `workflow/decide/changed.jsonl#a-step-under-way-fails-by-the-new-retry`       |
| `between-attempts` | a step that waits for its next attempt | its timer stands, and the attempt begins as the step is now, though that is of another kind or has no `retry`                                                                                                          | `workflow/decide/changed.jsonl#an-attempt-due-begins-though-no-retry-is-left` |
| `settled`          | a step settled or skipped              | it stays so, with its output, its error and its route, and is not begun again; a step that reads of it what is not there fails with `invalid-input`                                                                    | `workflow/decide/changed.jsonl#a-settled-step-read-otherwise`                 |

Why: what was begun may have had its effect, and what was not is the new workflow's to say.

<a id="sdk.workflow.changed.child-address"></a>
**sdk.workflow.changed.child-address** · MUST · rows — Where a child not yet started goes is read again, of the new workflow. One it fixes ([sdk.workflow.child.asked.name](#sdk.workflow.child.asked.name), [sdk.workflow.child.asked.declared](#sdk.workflow.child.asked.declared)) starts there and needs no leave. Else leave counts only for the address it was asked for.

Why: leave for one director is no leave for another, which a payload may name and nobody was asked of.

<a id="sdk.workflow.changed.child-address.given"></a>
**sdk.workflow.changed.child-address.given** · MUST · rows — Once a run goes on under another workflow that fixes no address, a step whose child is not started, with leave given or asked, fails with `workflow-changed`, that gate cleared. An `access.decide` that is the cause goes by [sdk.workflow.changed.child-address.answer](#sdk.workflow.changed.child-address.answer).

Why: the state keeps nothing of a call that answered, so an approval cannot be held against its address.

<a id="sdk.workflow.changed.child-address.answer"></a>
**sdk.workflow.changed.child-address.answer** · MUST · rows — An `access.decide` that allows or asks counts only where its intent's `context` names the `ref` and `pool` read now, or the workflow fixes them, which asks no more. Else the step fails so too, in a parked run as well.

Why: it may have been asked before the change and answer after it.

<a id="sdk.workflow.changed.child-address.again"></a>
**sdk.workflow.changed.child-address.again** · MUST · rows — A step that failed so is tried again by its `retry` and routed as after any failure, and its next attempt asks leave anew.

<a id="sdk.workflow.changed.child-address.back"></a>
**sdk.workflow.changed.child-address.back** · MUST · rows — A parked run that goes on under the gate's `wentOnHash` again keeps the leave it has.

Why: it was asked under that workflow, for the address it reads.

<a id="sdk.workflow.changed.child-number"></a>
**sdk.workflow.changed.child-number** · MUST · rows — A child whose run id ([child.run-id](#child.run-id)) the run has used, for a step that was of another kind then, takes the next `n` that is free.

<a id="sdk.workflow.changed.another-kind"></a>
**sdk.workflow.changed.another-kind** · MUST · rows — A step under way that is of another kind in the new workflow, and that waits for no call, child, gate or timer of its own, fails for good with `code: "workflow-changed"` as the run goes on.

<a id="sdk.workflow.changed.another-kind.awaits"></a>
**sdk.workflow.changed.another-kind.awaits** · MUST · rows — An input awaited is none of these, and neither are the steps a map or a race holds.

Why: any input may come or none, and those steps are the log's own.

<a id="sdk.workflow.changed.another-kind.map"></a>
**sdk.workflow.changed.another-kind.map** · MUST · rows — So does a step that is a `map` now and whose input is no list.

Why: it would hold no item, and complete having done nothing.

<a id="sdk.workflow.changed.denied"></a>
**sdk.workflow.changed.denied** · MUST · rows — Any other answer than an approval at the open gate fails the run with `code: "workflow-changed"`, the message the answer's `reason`, whatever hash the run is under by then.

<a id="sdk.workflow.changed.tried"></a>
**sdk.workflow.changed.tried** · MUST · rows — A cause other than an answer at the gate that finds a parked run under the gate's `wentOnHash` again, or under a workflow that takes `wentOnHash` over, lets it go on.

Why: a deployment taken back heals by itself.

<a id="sdk.workflow.changed.tried.anew"></a>
**sdk.workflow.changed.tried.anew** · MUST · rows — A cause, an approval of the old gate too, that finds a parked run under a third hash, and a workflow that does not take `wentOnHash` over, clears its gate and holds the log against that workflow.

Why: an approval was given to the version it named.

<a id="sdk.workflow.changed.tried.anew.judged"></a>
**sdk.workflow.changed.tried.anew.judged** · MUST · rows — Where the log fits the third workflow the run goes on; else the next gate opens, `wentOnHash` as it was.

<a id="sdk.workflow.changed.durable"></a>
**sdk.workflow.changed.durable** · MUST · rows — A workflow goes by a gate that parks the run as the cause comes ([director-version.parked](../common/director-version.md#director-version.parked)), a function's too, as if its own, and clears each: `wentOnHash` is the hash the run comes from, `directorHash` the one that parked it.

Why: the run then goes back to the workflow that began it, and no gate is left that nobody clears.

<a id="sdk.workflow.changed.cancelled"></a>
**sdk.workflow.changed.cancelled** · MUST · rows — A cancel ends a parked run as it ends any other.

<a id="sdk.module.receive.where-true"></a>
**sdk.module.receive.where-true** · MUST · rows — A `where` takes an input only by answering `true`: any other answer, a number or a string among them, leaves the input to others and is no failure.

<a id="sdk.stored.step-kind"></a>
**sdk.stored.step-kind** · MUST · rows — A stored step's kind is the key whose value is what it calls, and there is no other, each with the options its helper takes:

| kind    | document                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| run     | `{ "run": "triage" }`                                                                                                                |
| tool    | `{ "tool": "refund" }`                                                                                                               |
| call    | `{ "call": "payments:charge" }`                                                                                                      |
| send    | `{ "send": "lead@example.com" }`                                                                                                     |
| receive | `{ "receive": "payments:settled", "where": "settles" }`                                                                              |
| compute | `{ "compute": "ticket" }`                                                                                                            |
| map     | `{ "map": { ...a step }, "concurrency": 2 }`                                                                                         |
| loop    | `{ "loop": "editor", "while": "tooLong", "maxIterations": 5 }`                                                                       |
| wait    | `{ "wait": { "forMs": 1000 } }` (or `{ "until": selector }`)                                                                         |
| race    | `{ "race": { "approved": { "tool": "ask_editor" }, "expired": { "wait": { "forMs": 86400000 } } } }` (each racer a step by its name) |

Example `workflow/stored/race.jsonl#a-race-stored-as-json-loads-to-the-same-director-as-in-code`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "answer": {
          "race": {
            "approved": { "tool": "ask_editor" },
            "expired": { "wait": { "forMs": 1000 } }
          }
        }
      }
    }
  },
  "answer": { "ref": "w" }
}
```

<a id="sdk.stored.refused"></a>
**sdk.stored.refused** · MUST · rows

| key           | when                                                                                                                        | answer | message             | example                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------- | ----------------------------------------------------------------------------------------- |
| `unheld`      | loading a document that names what the registry does not hold                                                               | throws | lists what it holds | `workflow/stored/load.jsonl#loadworkflow-refuses-a-document-naming-a-function-director-o` |
| `kinds`       | loading a step with none or several of the kinds                                                                            | throws |                     | `workflow/stored/load.jsonl#loadworkflow-refuses-a-document-that-is-not-an-object-with-s` |
| `two-modules` | loading with a registry holding two modules of one name                                                                     | throws |                     | `workflow/stored/load.jsonl#two-modules-of-one-name-are-refused`                          |
| `field`       | loading a document that takes a field there is none of                                                                      | throws |                     | `workflow/stored/load.jsonl#loadworkflow-refuses-a-document-that-is-not-an-object-with-s` |
| `define`      | loading a document whose workflow is refused as it is defined ([sdk.workflow.define.refuses](#sdk.workflow.define.refuses)) | throws |                     | `workflow/stored/load.jsonl#loadworkflow-refuses-a-document-that-is-not-an-object-with-s` |

Example `workflow/stored/load.jsonl#two-modules-of-one-name-are-refused`:

```json
{
  "given": {
    "workflow": { "id": "w", "steps": { "rest": { "wait": { "forMs": 1 } } } },
    "registry": { "modules": ["payments", "payments"] }
  },
  "answer": { "refused": { "code": "modules" } }
}
```

<a id="sdk.stored.no-shapes"></a>
**sdk.stored.no-shapes** · MUST · rows — A stored workflow has no `accepts` or `returns` shapes.

Example `workflow/stored/load.jsonl#a-stored-workflow-has-no-accepts-shape-and-its-steps-no-retu`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "accepts": {},
      "steps": { "rest": { "wait": { "forMs": 1 } } }
    }
  },
  "answer": { "refused": { "code": "field" } }
}
```

Why: each holds a schema, which JSON does not.

<a id="sdk.person.answer.opens"></a>
**sdk.person.answer.opens** · MUST · rows — The director opens an `answer` gate carrying the pending result's `request` and the `call` (an agent) or the `stepId` (a workflow), and waits.

<a id="sdk.person.answer.workflow"></a>
**sdk.person.answer.workflow** · MUST · rows — The workflow completes the step with the answer as its output.

<a id="sdk.stored.refused-code"></a>
**sdk.stored.refused-code** · MUST · rows — A stored workflow refused before any run is refused with one of these codes beside its message; a row matches the code, never the message:

| key              | when                                                                                                                                                                                                                                                                                                                                                                                                                         | answer           | example                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------- |
| `not-a-workflow` | a document that is not an object with steps, or whose steps are none                                                                                                                                                                                                                                                                                                                                                         | `not-a-workflow` | `workflow/stored/define.jsonl#defineworkflow-refuses-a-workflow-with-no-steps`                |
| `field`          | a field the document, a step of its kind, a race, a retry, a wait or a selector takes none of (an `accepts` or `returns` among them), or lacks: a loop without `while` or `maxIterations`, a `retry` without `attempts` or `backoffMs`, a wait of neither form or of both; a value of another form than its field takes, a step, racers or a selector that are no object, or a director named in no form a stored step takes | `field`          | `workflow/stored/load.jsonl#a-stored-workflow-has-no-accepts-shape-and-its-steps-no-retu`     |
| `unheld`         | a name the registry does not hold: a director, a tool, a function, a module's op or input                                                                                                                                                                                                                                                                                                                                    | `unheld`         | `workflow/stored/load.jsonl#loadworkflow-refuses-a-document-naming-a-function-director-o`     |
| `modules`        | two modules of one name, in the registry or among the workflow's steps                                                                                                                                                                                                                                                                                                                                                       | `modules`        | `workflow/stored/load.jsonl#two-modules-of-one-name-are-refused`                              |
| `kind`           | a step, a map's step or a racer with none or several of the kinds, a map's step that is a map or a race, a racer of a kind that does not race                                                                                                                                                                                                                                                                                | `kind`           | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-with-none-of-run-tool-call-sen`   |
| `id`             | a workflow id that is no name, or a step or racer id that is no protocol id or is taken (a step's, another racer's, a map item's)                                                                                                                                                                                                                                                                                            | `id`             | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-id-that-is-not-a-protocol-id`     |
| `names`          | an `after`, `onFailure` or `compensate` naming no step, or the step itself                                                                                                                                                                                                                                                                                                                                                   | `names`          | `workflow/stored/define.jsonl#defineworkflow-refuses-a-compensate-naming-no-step`             |
| `handlers`       | a step that takes both `onFailure` and `compensate`                                                                                                                                                                                                                                                                                                                                                                          | `handlers`       | `workflow/stored/define.jsonl#a-step-routes-its-failure-once-it-has-failed-for-good-with-o`   |
| `cycle`          | steps that wait on each other in a cycle                                                                                                                                                                                                                                                                                                                                                                                     | `cycle`          | `workflow/stored/define.jsonl#defineworkflow-refuses-steps-that-come-after-each-other-in-a`   |
| `input`          | a step after several steps with no `input`                                                                                                                                                                                                                                                                                                                                                                                   | `input`          | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-that-comes-after-several-steps`   |
| `count`          | a count that is not a positive integer (`retry.attempts`, `timeoutMs`, `forMs`, `maxIterations`, `scheduleToStartMs`, a map's `concurrency`), or a `retry.backoffMs` or a map's `tolerate` that is not a whole number                                                                                                                                                                                                        | `count`          | `workflow/stored/define.jsonl#scheduletostartms-a-positive-integer-on-run-loop-and-a-map-s`   |
| `tool`           | a `tool` step, a map's or a racer among them, naming none of the workflow's `tools`                                                                                                                                                                                                                                                                                                                                          | `tool`           | `workflow/stored/define.jsonl#a-tool-step-must-name-one-of-the-tools-when-they-are-given`     |
| `placement`      | a map's step or a racer that takes `after`, `input`, `onFailure`, `compensate` or `when`, or a race that takes `timeoutMs` or `retry`                                                                                                                                                                                                                                                                                        | `placement`      | `workflow/stored/define.jsonl#defineworkflow-refuses-a-map-s-step-that-takes-compensate`      |
| `racers`         | a race of fewer than two racers                                                                                                                                                                                                                                                                                                                                                                                              | `racers`         | `workflow/stored/race.jsonl#defineworkflow-refuses-a-race-of-fewer-than-two-racers`           |
| `winner`         | a comparison of a race's winner with a name none of its racers has                                                                                                                                                                                                                                                                                                                                                           | `winner`         | `workflow/stored/race.jsonl#defineworkflow-refuses-a-comparison-of-a-race-s-winner-with`      |
| `path`           | a path that reads nothing, names no step, or reads the step itself                                                                                                                                                                                                                                                                                                                                                           | `path`           | `workflow/stored/define.jsonl#defineworkflow-refuses-a-path-whose-root-is-neither-input-no`   |
| `error-read`     | a path to the error of a step with neither `onFailure` nor `compensate`                                                                                                                                                                                                                                                                                                                                                      | `error-read`     | `workflow/stored/presence.jsonl#defineworkflow-refuses-a-step-that-reads-the-error-of-a-step` |
| `never-runs`     | a step that can never run                                                                                                                                                                                                                                                                                                                                                                                                    | `never-runs`     | `workflow/stored/define.jsonl#defineworkflow-refuses-a-step-that-can-never-run-a-handler-t`   |
| `output-absent`  | an `output` that may read a value that is not there once the run completes                                                                                                                                                                                                                                                                                                                                                   | `output-absent`  | `workflow/stored/define.jsonl#a-workflow-s-output-cannot-rest-on-a-compensation-which-runs`   |
| `shape`          | a selector the shape declared for the value it reads does not have                                                                                                                                                                                                                                                                                                                                                           | `shape`          | `workflow/stored/race.jsonl#defineworkflow-refuses-a-path-into-a-race-s-output-that-is-n`     |
| `address`        | a child's address that cannot be: a literal ref or pool that is no name, a declared set beside a literal, a set with no name in it, a hash beside a selector ref                                                                                                                                                                                                                                                             | `address`        | `workflow/stored/define.jsonl#defineworkflow-refuses-a-literal-address-that-is-no-name-and`   |

Example `workflow/stored/define.jsonl#scheduletostartms-a-positive-integer-on-run-loop-and-a-map-s`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": { "one": { "run": "editor", "scheduleToStartMs": 0 } }
    },
    "registry": {
      "directors": [
        {
          "ref": "editor",
          "hash": "sha256-5d3c7748ad772fcd97d34b38119b76f0c6c47b6f7c5d5ff595e46910371a32e9"
        }
      ]
    }
  },
  "answer": { "refused": { "code": "count" } }
}
```

<a id="sdk.stored.schema"></a>
**sdk.stored.schema** · MUST · rows — `workflow-stored.schema.json` states a stored workflow's structure: every document a loader accepts fits it, and none it refuses as `not-a-workflow`, `field` or `kind` does.

Example `workflow/stored/define.jsonl#`:

```json
{}
```

<a id="sdk.stored.function-stubs"></a>
**sdk.stored.function-stubs** · MUST · rows — A row names a stored workflow's functions as stubs, `const`, `echo`, `fail` and `table`, and every implementation runs a stub as `workflow-function.schema.json` says.

Example `workflow/functions.jsonl#const-answers-its-value`:

```json
{
  "given": {
    "stub": { "fn": "const", "value": { "a": [1, 2] } },
    "args": [7, "x"]
  },
  "answer": { "returns": { "a": [1, 2] } }
}
```

<a id="sdk.durable.undo-retry"></a>
**sdk.durable.undo-retry** · MAY · ts — Where its author names none, an SDK is best to write for an undo a `retry` of 10 attempts from 1000 ms.

Why: the record always holds one ([durable.undo.record](durable.md#durable.undo.record)), and a stop or a failure is not to give up on an undo at its first fault.
