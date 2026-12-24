// What the types refuse in a workflow; see tools.ts for how to read it.
import {
  agent,
  defineModule,
  tool,
  type,
  workflow,
  type Flow,
  type Flowing,
} from "../../../index.ts";
import { charge, Order, refund, shipping } from "../programs/order.ts";

const strict = tool({
  name: "strict",
  input: type({ charge: { chargeId: "string" } }),
  run: () => 1,
});
const rare = tool({ name: "rare", input: type({}), run: () => 1 });
const clerk = agent({ name: "clerk", instructions: "x" });
const talker = agent({ name: "t", instructions: "x", conversation: true });
const judge = agent({ name: "judge", instructions: "x" });
const { ops: held } = defineModule({
  name: "log",
  ops: { note: { input: type({ text: "string" }), output: type({}) } },
});
const pay = defineModule({
  name: "pay",
  ops: { hold: { input: type({ cents: "number" }), output: type({}) } },
});
function* loose(flow: Flow, n = 0): Flowing<number> {
  yield* flow.call(rare, {});
  return n;
}
function* tight(flow: Flow<typeof charge>): Flowing<void> {
  yield* flow.call(charge, { order: "", cents: 1 });
}

workflow({
  name: "n0",
  version: "1",
  uses: [talker],
  *run(flow) {
    // wrong TS2379: a conversation never ends
    yield* flow.child(talker, "x");
    // wrong TS2554: a typed answer needs a shape to be held against
    yield* flow.ask<number>("count");
    // right
    yield* flow.ask("count");
  },
});
workflow({
  name: "n1",
  version: "1",
  input: Order,
  uses: [charge, refund, strict, clerk, pay, shipping],
  *run(flow, o) {
    const input = { order: o.id, cents: 1 };
    yield* flow.call(charge, input);
    yield* flow.call(pay.ops.hold, { cents: 1 });
    yield* flow.child(clerk, "x");
    yield* loose(flow);
    yield* tight(flow);
    // wrong TS2379: a tool that is not in uses
    yield* flow.call(rare, {});
    // wrong TS2379: an agent that is not in uses
    yield* flow.child(judge, "x");
    // wrong TS2345: an op that is not in uses
    yield* flow.call(held.note, { text: "" });
    // wrong TS2561: a key misspelt
    yield* flow.call(charge, { order: o.id, cent: 1 });
    // wrong TS2741: a key left out
    yield* flow.call(charge, { order: o.id });
    // wrong TS2345: a tool is given and not its name
    yield* flow.call("charge", input);
    // wrong TS2339: a step has nothing before it is waited for
    const made = flow.call(charge, input);
    yield* made;
    console.log(made.chargeId);
    // wrong TS2322: the undo may be sent without what the step gave, and its input needs it
    yield* flow.call(charge, input, {
      undo: (c) => flow.call(strict, { charge: c }),
    });
    // wrong TS2339: what a step will have given has no parts
    yield* flow.call(charge, input, {
      undo: (c) => flow.call(refund, { charge: c.chargeId }),
    });
    // wrong TS2322: an undo does something
    yield* flow.call(charge, input, { undo: () => flow.now() });
    // wrong TS2322: a child's input
    yield* flow.child(shipping, { order: o.id, price: "9" });
    // wrong TS2322: a duration
    yield* flow.approve("m", {}, { timeout: "1 day" });
    // right
    const first = yield* flow.race({ a: flow.now(), late: flow.sleep("1h") });
    // wrong TS2367: no such racer
    if (first.winner === "latte") return;
    // wrong TS2551: a key the input has not
    console.log(o.lins);
    // wrong TS2345: a helper's input
    yield* loose(flow, o.id);
    // right
  },
});
// wrong TS2345: no version
workflow({
  name: "n0",
  *run(flow) {
    yield* flow.now();
  },
});
// wrong TS2322: what it gives is not its output
workflow({
  name: "w19",
  version: "1",
  output: type({ n: "number" }),
  *run(flow) {
    return { n: yield* flow.now() };
  },
});
// wrong TS2322: async
workflow({
  name: "w20",
  version: "1",
  async run(flow) {
    await Promise.resolve(flow);
  },
});
// wrong TS2322: a name is no tool
workflow({
  name: "w21",
  version: "1",
  uses: ["charge"],
  *run(flow) {
    yield* flow.now();
  },
});
