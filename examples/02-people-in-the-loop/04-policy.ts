// A policy over tools. The access port is asked about each tool call as one
// question: may `agent:<id>` do `tool:<name>` on `run:<runId>`? The
// access-grants adapter takes rules like those of 03-approval, each field a
// pattern: `*`, a kind's `*` (`tool:*`), the word itself, or, where the
// value is a name, every name under one (`agent:support/*`). It denies
// whatever no rule allows. A tool the agent did not name in `tools` is
// refused before access is even asked, though the tools port lists it.

import { createAccessGrants } from "@corbits-experimental/core-adapter-access-grants";
import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const orderId = type({ id: "string" });
const lookupOrder = defineTool({
  name: "lookup_order",
  description: "Look an order up by id.",
  input: orderId,
  handler: ({ id }) => `order ${id}: shipped`,
});
const refundOrder = defineTool({
  name: "refund_order",
  description: "Refund an order by id.",
  input: orderId,
  handler: ({ id }) => `refunded ${id}`,
});
const deleteAccount = defineTool({
  name: "delete_account",
  handler: () => "deleted",
});

const agent = defineAgent({
  id: "support/clerk",
  systemPrompt: "Help customers with their orders.",
  tools: [lookupOrder, refundOrder],
});

const result = await runLocal(agent, {
  input: "Refund order 42 and close my account.",
  ports: {
    access: createAccessGrants({
      rules: [
        {
          agent: "agent:support/*",
          action: "tool:lookup_order",
          resource: "*",
          decision: "allow",
        },
      ],
    }),
  },
  tools: [deleteAccount],
  script: [
    callTool("lookup_order", { id: "42" }),
    callTool("refund_order", { id: "42" }),
    callTool("delete_account"),
    "Order 42 has shipped; I can neither refund it nor close accounts.",
  ],
});

console.log(toolResults(result.state).map((toolResult) => toolResult.text)); // ["order 42: shipped", "Permission denied: refund_order is not allowed.", "unknown tool delete_account"]
