// A step does not have to be an agent. `flow.call` calls a tool directly,
// with no model in between. What the tool gives is the step's value, and
// its type is known: a field that `stock_level` does not give is an error
// in the editor. `run` runs a workflow once and gives what it returns.
// Nothing is scripted here, because no model is asked anything.

import { run, tool, type, workflow } from "@corbits-experimental/core";

const stockLevel = tool({
  name: "stock_level",
  input: type({ sku: "string" }),
  run: ({ sku }) => ({ sku, units: 2 }),
});
const placeOrder = tool({
  name: "place_order",
  input: type({ sku: "string", units: "number" }),
  run: ({ sku, units }) => `Ordered ${10 - units} of ${sku}.`,
});

const restock = workflow({
  name: "restock",
  version: "1",
  input: type({ sku: "string" }),
  uses: [stockLevel, placeOrder],
  *run(flow, { sku }) {
    const count = yield* flow.call(stockLevel, { sku });
    const order = yield* flow.call(placeOrder, count);
    return { count, order };
  },
});

console.log(await run(restock, { sku: "KETTLE-1" })); // {"count": {"sku": "KETTLE-1", "units": 2}, "order": "Ordered 8 of KETTLE-1."}
