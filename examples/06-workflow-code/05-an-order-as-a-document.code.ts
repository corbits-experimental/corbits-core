// The order of 04-an-order in code, without the `returns` shape of
// validate's output, because a document cannot hold one. This file holds
// the module, agent, tools and Rust functions that the document in
// 05-an-order-as-a-document names, and the workflow whose hash the document
// matches.

import { readFileSync } from "node:fs";
import { defineTool } from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import {
  call,
  compute,
  defineAgent,
  defineWorkflow,
  from,
  map,
  object,
  receive,
  run,
  tool,
  wasm,
} from "@corbits-experimental/core";
import { type } from "arktype";

export const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ order: "string", cents: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});
export const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write the customer a one-line thank-you for the order.",
});
export const askReviewer = defineTool({
  name: "ask_reviewer",
  handler: (order) => ({ pending: { request: order } }),
});
export const notify = defineTool({
  name: "notify",
  input: type({ input: "string" }),
  handler: ({ input }) => {
    if (input === "fax") throw new Error("no fax line");
    return `told by ${input}`;
  },
});

export const orderRules = await wasm(
  readFileSync(new URL("../rust/orders/orders.wasm", import.meta.url)),
);
const validated = (field: string) => from(`steps.validate.output.${field}`);

export const inCode = defineWorkflow({
  id: "order",
  steps: {
    validate: compute(orderRules.fn("validate")),
    draft: run(writer, { input: validated("summary") }),
    review: tool("ask_reviewer", {
      after: ["draft"],
      input: validated("summary"),
      when: validated("review"),
    }),
    charge: call(payments.ops.charge, {
      after: ["draft", "review"],
      input: object({ order: validated("id"), cents: validated("cents") }),
    }),
    paid: receive(payments.inputs.settled, {
      input: from("steps.charge.output.chargeId"),
      where: orderRules.fn("settles"),
      timeoutMs: 86_400_000,
    }),
    notify: map(tool("notify"), {
      after: ["paid"],
      input: validated("channels"),
      tolerate: 1,
    }),
  },
  output: object({
    reply: from("steps.draft.output"),
    told: from("steps.notify.output"),
  }),
});
