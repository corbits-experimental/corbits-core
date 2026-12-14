// A step does not have to be an agent. `tool` calls a tool directly, with
// the step's input as its arguments and no model in between. The tool's
// result is the step's output. Nothing is scripted here, because no model
// is asked anything.

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import { defineWorkflow, tool } from "@corbits-experimental/core";
import { type } from "arktype";

const stockLevel = defineTool({
  name: "stock_level",
  input: type({ sku: "string" }),
  handler: ({ sku }) => ({ sku, units: 2 }),
});
const placeOrder = defineTool({
  name: "place_order",
  input: type({ sku: "string", units: "number" }),
  handler: ({ sku, units }) => `Ordered ${10 - units} of ${sku}.`,
});

const workflow = defineWorkflow({
  id: "restock",
  steps: {
    count: tool("stock_level"),
    order: tool("place_order", { after: ["count"] }),
  },
});

const result = await runLocal(workflow, {
  input: { sku: "KETTLE-1" },
  tools: [stockLevel, placeOrder],
});

console.log(result.output); // {"count": {"sku": "KETTLE-1", "units": 2}, "order": "Ordered 8 of KETTLE-1."}
