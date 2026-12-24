// See pins-parts.ts: nothing that stands here may be touched.

import {
  defineDirector,
  Failed,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
import { or, plan } from "@corbits-experimental/core/plan";
import { load } from "@corbits-experimental/core/stored";
import { jsonRef } from "@corbits-experimental/core-protocol";
import { add, bank, helper, library, take, type Pinned } from "./pins-parts.ts";

const giveBack = tool({
  name: "give-back",
  input: type({ n: "number" }),
  idempotent: true,
  run: ({ n }) => ({ back: n }),
});
const breaks = tool({
  name: "breaks",
  run: () => {
    throw new Failed({ code: "broken", message: "It broke." });
  },
});
const child = workflow({
  name: "child",
  version: "1",
  input: type({ n: "number" }),
  uses: [add],
  *run(flow, { n }) {
    return yield* flow.call(add, { n });
  },
});
const whole = workflow({
  name: "whole",
  version: "1",
  input: type({ n: "number" }),
  uses: [add, take, child, bank],
  *run(flow, { n }) {
    const one = yield* flow.call(add, { n });
    const two = yield* flow.child(child, { n: one });
    yield* flow.approve("go", { two });
    const { of } = yield* flow.receive(bank.inputs.paid);
    const { rate } = yield* flow.call(bank.ops.rate, { of });
    const first = yield* flow.race({
      call: flow.call(take, { n: rate }),
      late: flow.sleep("1h"),
    });
    const all = yield* flow.all([
      flow.call(add, { n: two }, { name: "left" }),
      flow.call(add, { n: rate }, { name: "right" }),
    ]);
    return { first, all };
  },
});
const undone = workflow({
  name: "undone",
  version: "1",
  uses: [take, giveBack, breaks],
  *run(flow) {
    yield* flow.call(
      take,
      { n: 1 },
      { undo: () => flow.call(giveBack, { n: 1 }) },
    );
    yield* flow.call(breaks, {});
  },
});
const document = {
  id: "stored",
  steps: {
    more: { tool: "add", input: { from: "input" } },
    words: { compute: "words", input: { from: "steps.more.output" } },
  },
  output: { from: "steps.words.output" },
};
const functions = library;

export const workflows: Readonly<Record<string, Pinned>> = {
  "a workflow": {
    definition: whole,
    input: { n: 1 },
    act: async (run) => {
      await (await run.gate("go")).approve();
      await run.push(bank.inputs.paid({ of: "euro" }, { id: "paid-1" }));
    },
  },
  "a workflow undone": { definition: undone, input: null },
  "a plan": {
    definition: plan({ name: "steps", input: type({ n: "number" }) }, (p) => {
      const more = p.call("more", add, { n: p.input.n });
      const large = p.compute("large", more, (n) => Number(n) > 100);
      const told = p.run("told", helper, "Hello", { when: large });
      const said = p.compute("words", more, library.fn("words"));
      const raced = p.race("raced", { n: p.input.n }, (r) => ({
        call: r.call(take),
        late: r.wait("1h"),
      }));
      return { said, winner: raced.winner, told: or(told, "nobody") };
    }),
    input: { n: 1 },
  },
  // `add` gives a number, which the log holds as `{ value }`.
  "a stored workflow": {
    definition: load(document, { uses: [add], functions }),
    input: { n: 1 },
  },
  "a stored workflow that takes over": {
    definition: load(document, {
      uses: [add],
      functions,
      takesOver: [`sha256-${"0".repeat(64)}`],
    }),
    input: { n: 1 },
  },
  "a director": {
    definition: defineDirector({
      id: "director",
      tools: [add],
      decide: (_state, cause) =>
        cause.type === "started"
          ? [{ type: "complete", output: jsonRef("done") }]
          : [],
    }),
    input: null,
  },
};
