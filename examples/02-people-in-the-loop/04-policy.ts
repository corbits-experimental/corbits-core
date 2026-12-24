// A policy over tools. A runtime's `access` is asked about each tool call as
// one question: may `agent:<name>` do `tool:<name>` on `run:<runId>`? It
// stands beside the tools' own `approve`, and the stricter of the two
// decides. The access-grants adapter takes rules, each field a pattern: `*`,
// a kind's `*` (`tool:*`), the word itself, or, where the value is a name,
// every name under one (`agent:support/*`). It denies whatever no rule
// allows. A tool the agent did not name in `tools` is refused before access
// is even asked, though the runtime has it.

import { createAccessGrants } from "@corbits-experimental/core-adapter-access-grants";
import { agent, tool, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const orderId = type({ id: "string" });
const lookupOrder = tool({
  name: "lookup_order",
  description: "Look an order up by id.",
  input: orderId,
  run: ({ id }) => `order ${id}: shipped`,
});
const refundOrder = tool({
  name: "refund_order",
  description: "Refund an order by id.",
  input: orderId,
  run: ({ id }) => `refunded ${id}`,
});
const deleteAccount = tool({
  name: "delete_account",
  run: () => "deleted",
});

const clerk = agent({
  name: "support/clerk",
  instructions: "Help customers with their orders.",
  tools: [lookupOrder, refundOrder],
});

await using app = testRuntime({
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
  tools: [deleteAccount],
  replies: [
    lookupOrder.calls({ id: "42" }),
    refundOrder.calls({ id: "42" }),
    deleteAccount.calls(),
    "Order 42 has shipped; I can neither refund it nor close accounts.",
  ],
});
const run = await app.start(clerk, "Refund order 42 and close my account.");
await run.output();

const calls = await run.calls();
console.log(calls.map(({ output, error }) => error?.message ?? output)); // ["order 42: shipped", "Permission denied: refund_order is not allowed.", "unknown tool delete_account"]
