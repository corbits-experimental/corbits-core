# Every role: abi

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [abi.library](#abilibrary)
- [abi.imports](#abiimports)
- [abi.exports](#abiexports)
- [abi.call](#abicall)
- [abi.fuel](#abifuel)
- [abi.trap](#abitrap)
- [abi.outside](#abioutside)

## abi.library

<a id="abi.library.valid"></a>
**abi.library.valid** · MUST · rows — The library is valid as shipped, in WebAssembly 1.0 with the sign-extension, non-trapping float-to-int and bulk memory instructions (`memory.copy`, `memory.fill`, `memory.init`, `data.drop`).

Example `wasm/abi.jsonl#a-global-it-does-not-declare`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f630000047370696e00010a180205004180080b10000340428094ebdc0324000c000b000b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "invalid" } }
}
```

## abi.imports

<a id="abi.imports.memory"></a>
**abi.imports.memory** · MUST · rows — A library imports exactly one thing, `env.memory`, a memory that declares a maximum.

Example `wasm/abi.jsonl#env-memory-not-imported`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e6000000201000302010007090105616c6c6f6300000a070105004180080b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "no-memory" } }
}
```

## abi.exports

<a id="abi.exports.alloc"></a>
**abi.exports.alloc** · MUST · rows — `alloc(len: i32) -> i32` gives the address of `len` bytes the host may write.

<a id="abi.exports.function"></a>
**abi.exports.function** · MUST · rows — Each function is `name(ptr: i32, len: i32) -> i64`.

<a id="abi.exports.own-names"></a>
**abi.exports.own-names** · MUST · rows — `alloc` and `trap_message` are the ABI's own, not functions it offers.

## abi.call

<a id="abi.call.answer"></a>
**abi.call.answer** · MUST · rows — The function answers `ptr << 32 | len` of UTF-8 JSON in the memory, `{ "ok": value }` or `{ "error": message }`.

Example `wasm/abi.jsonl#error-answer`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107110205616c6c6f63000005726f75746500010a110205004180080b0900429680808080020b0b1c010041100b167b226572726f72223a226e6f207469636b657473227d"
    },
    "calls": [{ "fn": "route", "args": [1] }]
  },
  "answer": { "functions": ["route"], "calls": [{ "error": "no tickets" }] }
}
```

## abi.fuel

<a id="abi.fuel.budget"></a>
**abi.fuel.budget** · MUST · rows — A call (the start function, `alloc` and the function) may spend 1,000,000,000.

Example `wasm/abi.jsonl#start-spends-the-call-s-fuel`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f7279020101020305040001010207140305616c6c6f630000047370696e0001016600020801030a1e0405004180080b080003400c000b000b0300000b09004100410010011a0b0b0100"
    },
    "calls": [{ "fn": "f", "args": [1] }]
  },
  "answer": {
    "functions": ["spin", "f"],
    "calls": [{ "refused": { "code": "out-of-fuel" } }]
  }
}
```

<a id="abi.fuel.region"></a>
**abi.fuel.region** · MUST · rows — A region is a function's body, or a loop's body (after its `loop` instruction, up to and including its `end`), less the bodies of the loops inside it.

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

<a id="abi.fuel.region.count"></a>
**abi.fuel.region.count** · MUST · rows — A region's count is the instructions in it, `block`, `if`, `else`, each `end` and the `loop` instruction of each loop inside it included.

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

<a id="abi.fuel.fixed"></a>
**abi.fuel.fixed** · MUST · unobservable — The budget is ABI 1's: no library, definition or node sets it, and a different budget is a new ABI number.

<a id="abi.fuel.more"></a>
**abi.fuel.more** · MAY · unchecked — A function that needs more does less in one call (a `map` step calls it once per item, each call with its own budget), or the work belongs in a tool, which runs outside the decision and spends no fuel.

## abi.trap

<a id="abi.trap.message"></a>
**abi.trap.message** · MAY · unchecked — A library may export `trap_message() -> i64`, `ptr << 32 | len` of UTF-8 text saying why.

## abi.outside

<a id="abi.outside.recursion"></a>
**abi.outside.recursion** · MAY · unchecked — How deep a call may recurse is not in the ABI: the engine and the thread it runs on set it.

<a id="abi.outside.memory"></a>
**abi.outside.memory** · MAY · unchecked — Whether a host can give memory up to the library's maximum is not in the ABI.
