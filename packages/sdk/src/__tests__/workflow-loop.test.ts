import { expect, test } from "bun:test";
import { defineWorkflow, loop, wasm } from "../internal/lower.ts";
import { library, TRAP } from "./wasm-fixtures.ts";
import { Log, STARTED } from "./log.ts";
import {
  apply,
  childDone,
  type ChildReport,
  editor,
  lines,
} from "./workflow-fixtures.ts";

// A loop's functions as WebAssembly: what the loop rows of the corpus
// (conformance/workflow/decide/loop.jsonl) say of a function written as a
// stub, a wasm function does too.

const firstOutput: ChildReport = {
  status: "completed",
  output: { ref: "text:Still long" },
};

type Fns = Pick<Parameters<typeof loop>[1], "while" | "carry">;

test("a wasm function is a loop's `while` and `carry` as an arrow would be, and its trap fails the loop with code `loop-function` [sdk.wasm.fn][sdk.wasm.fails-slot]", async () => {
  const traps = await wasm(library({ functions: { boom: TRAP } }));
  const boom = traps.fn<[unknown], never>("boom");
  const slots: [string, Fns][] = [
    ["while", { while: boom }],
    ["carry", { while: () => true, carry: boom }],
  ];
  for (const [name, fns] of slots) {
    const throwing = defineWorkflow({
      id: "revise",
      steps: { revise: loop(editor, { maxIterations: 2, ...fns }) },
    });
    const log = new Log().started("A long tagline");
    apply(log, throwing.decide(log.state(), STARTED));
    const done = childDone(log, "revise", 1, firstOutput);
    const said = lines(throwing.decide(log.state(), done));
    expect(said[0]).toBe("step.failed revise");
    expect(said[1]).toStartWith(
      `fail loop-function: step revise: ${name} threw: wasm function boom: `,
    );
  }
});
