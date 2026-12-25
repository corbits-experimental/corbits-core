// Function ABI 1 as a call meets it is data: wasm/abi.jsonl and
// wasm/fuel.jsonl in the protocol's corpus, matched by code
// (conformance-rows.test.ts). What stays is TypeScript's own: a wasm
// function in a definition's slots and hash, and the host's wording.

import { expect, test } from "bun:test";
import type {
  Cause,
  Command,
  RunState,
} from "@corbits-experimental/core-protocol";
import {
  compute,
  defineDirector,
  defineWorkflow,
  wasm,
} from "../internal/lower.ts";
import { wasmAddress } from "../internal/definition/wasm.ts";
import { Log, STARTED } from "./log.ts";
import { answer, library, sleb, SPIN, TRAP } from "./wasm-fixtures.ts";
import { lines } from "./workflow-fixtures.ts";

const OUT_OF_FUEL =
  "ran out of fuel (1000000000 a call, fixed by function ABI 1): give the call less to do (a map step calls the function once per item) or do the work in a tool";

test("a compute whose wasm function runs out of fuel fails with `compute-function`, and a decide that does throws [sdk.wasm.fails-slot][sdk.wasm.fn][abi.fuel.exhausted]", async () => {
  const spins = await wasm(library({ functions: { spin: SPIN } }));
  const workflow = defineWorkflow({
    id: "w",
    steps: { forever: compute(spins.fn("spin")) },
  });
  const state = new Log().started(1, "w").state();
  expect(lines(workflow.decide(state, STARTED)).at(-1)).toBe(
    `fail compute-function: step forever: wasm function spin: ${OUT_OF_FUEL}`,
  );
  const director = defineDirector({
    id: "d",
    decide: spins.fn<[RunState, Cause], Command[]>("spin"),
  });
  expect(() => director.decide(state, STARTED)).toThrow(OUT_OF_FUEL);
});

const hashOf = async (bytes: Uint8Array, name: string): Promise<string> => {
  const fns = await wasm(bytes);
  return defineWorkflow({
    id: "w",
    steps: { route: compute(fns.fn(name)) },
  }).hash;
};

test("a function that is an export of a WebAssembly library is named in a definition's hash by its content address, `sha256-` and the hex SHA-256 of its library's bytes, and its export name [sdk.function.wasm][sdk.wasm.hash]", async () => {
  const bytes = library({ functions: { a: TRAP, b: TRAP } });
  const other = library({ functions: { a: TRAP, b: TRAP }, maximum: 3 });
  const hash = await hashOf(bytes, "a");
  expect(await hashOf(bytes, "a")).toBe(hash);
  expect(await hashOf(bytes, "b")).not.toBe(hash);
  expect(await hashOf(other, "a")).not.toBe(hash);
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  expect(wasmAddress((await wasm(bytes)).fn("a"))).toEqual({
    wasm: `sha256-${sha}`,
    export: "a",
  });
});

const decide = async (maximum: number) =>
  (await wasm(library({ functions: { decide: TRAP }, maximum }))).fn<
    [RunState, Cause],
    Command[]
  >("decide");

test("`defineDirector({ id, decide, tools? })` makes a director of a `decide` the application holds, such as a wasm export, its ref the `id` and its tools those given; its hash covers its id, its decide and its tools, and it throws on an id that is not a name [sdk.define-director][sdk.define-director.hash][sdk.define-director.id-name]", async () => {
  const tool = { name: "t", description: "", inputSchema: {} };
  const hash = defineDirector({ id: "d", decide: await decide(2) }).hash;
  const variants = [
    defineDirector({ id: "d", decide: await decide(3) }),
    defineDirector({ id: "e", decide: await decide(2) }),
    defineDirector({ id: "d", decide: await decide(2), tools: [tool] }),
  ];
  expect(defineDirector({ id: "d", decide: await decide(2) }).hash).toBe(hash);
  expect(variants.map((d) => d.hash === hash)).toEqual([false, false, false]);
  expect([variants[2]?.ref, variants[2]?.tools]).toEqual(["d", [tool]]);
  const held = await decide(2);
  expect(defineDirector({ id: "d", decide: held }).decide).toBe(held);
  expect(() => defineDirector({ id: "a b", decide: () => [] })).toThrow(
    'defineDirector: id "a b" is not a name',
  );
});

// Grows the memory to three pages, then writes in the third.
// prettier-ignore
const THIRD = [
  0x41, 2, 0x40, 0, 0x1a, 0x41, ...sleb(131_072n), 0x41, 1, 0x3a, 0, 0,
  ...answer(16, 8),
];

test("a failed call throws `wasm function <name>:` and what the library's `trap_message` said, the engine's own words for a trap it did not explain, or the out-of-fuel message [abi.trap.message.read][abi.fuel.exhausted]", async () => {
  const says = await wasm(
    library({
      functions: { boom: TRAP, spin: SPIN, trap_message: answer(16, 8) },
      data: [[16, "no stock"]],
    }),
  );
  expect(() => says.fn("boom")(1)).toThrow(/^wasm function boom: no stock$/u);
  expect(() => says.fn("spin")(1)).toThrow(
    `wasm function spin: ${OUT_OF_FUEL}`,
  );
  const silent = await wasm(
    library({ functions: { boom: TRAP, third: THIRD }, maximum: 2 }),
  );
  expect(() => silent.fn("boom")(1)).toThrow(
    /^wasm function boom: .*nreachable/u,
  );
  expect(() => silent.fn("third")(null)).toThrow(
    /^wasm function third: .*Out of bounds memory access/u,
  );
});

test.each<[string, Parameters<typeof library>[0], string]>([
  [
    "no maximum",
    { functions: {}, maximum: false },
    "wasm: env.memory declares no maximum; link it with --max-memory",
  ],
  [
    "a host name",
    { functions: { corbits_fuel: TRAP } },
    "wasm: the library exports corbits_fuel; names beginning corbits_ are the host's",
  ],
  [
    "an instruction it cannot meter",
    { functions: { f: [0xd0, 0x70, 0x1a, 0x00] } },
    "wasm: the library uses an instruction (0xd0) that cannot be metered",
  ],
  [
    "another import",
    { functions: {}, imports: ["now"] },
    "wasm: the library imports env.now (function); a function may import only env.memory",
  ],
  [
    "no memory",
    { functions: {}, memory: false },
    "wasm: the library does not import env.memory; link it with --import-memory",
  ],
  [
    "no alloc",
    { functions: {}, alloc: false },
    "wasm: the library exports no alloc(length)",
  ],
])(
  "`wasm` refuses a library with %s in the host's wording",
  async (_what, fixture, message) => {
    await expect(wasm(library(fixture))).rejects.toThrow(message);
  },
);

test("an invalid library is refused with the engine's `CompileError`, and `.fn` refuses a name the library does not offer, listing those it does [sdk.wasm.fn.unknown]", async () => {
  // loop: global 0 = FUEL; br 0
  const refill = [0x03, 0x40, 0x42, ...sleb(1_000_000_000n), 0x24, 0, 0x0c, 0];
  const bytes = library({ functions: { spin: [...refill, 0x0b, 0x00] } });
  await expect(wasm(bytes)).rejects.toThrow(WebAssembly.CompileError);
  const traps = await wasm(
    library({ functions: { boom: TRAP, trap_message: TRAP } }),
  );
  for (const name of ["bang", "alloc", "trap_message"]) {
    expect(() => traps.fn(name)).toThrow(
      `wasm: the library exports no function ${name}; it exports boom`,
    );
  }
});
