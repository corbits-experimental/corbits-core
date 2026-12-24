// The same workflow as a plan. `p.call` adds a step that calls a tool. The
// tool's arguments are a reference to the workflow's input for the first
// step, and to what the first step gives for the second. A reference has
// the type of what it will stand for, so arguments that do not fit the tool
// are an error in the editor here too.

import { run, tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";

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

const restock = plan(
  { name: "restock", input: type({ sku: "string" }) },
  (p) => {
    const count = p.call("count", stockLevel, p.input);
    p.call("order", placeOrder, count);
  },
);

console.log(await run(restock, { sku: "KETTLE-1" })); // {"count": {"sku": "KETTLE-1", "units": 2}, "order": "Ordered 8 of KETTLE-1."}
