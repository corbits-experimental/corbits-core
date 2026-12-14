// A workflow can send a message to someone outside it. `send` makes a step
// that sends one through the messaging port. Here that port is the memory
// messaging adapter, which only keeps what it is given; a mail or HTTP adapter
// would deliver it (08-swapping-adapters/07-a-message-from-outside). The
// message step handles the refund's failure. It reads what the refund step
// was given, `steps.refund.input`, and why it failed,
// `steps.refund.error`.

import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import { defineTool, runLocal } from "@corbits-experimental/core-local";
import {
  defineWorkflow,
  from,
  object,
  send,
  tool,
} from "@corbits-experimental/core";

const refund = defineTool({
  name: "refund",
  handler: () => {
    throw new Error("card expired");
  },
});

const workflow = defineWorkflow({
  id: "refund",
  steps: {
    refund: tool("refund", { onFailure: "tellOps" }),
    tellOps: send("ops@example.com", {
      subject: "Refund failed",
      input: object({
        order: from("steps.refund.input.order"),
        why: from("steps.refund.error.message"),
      }),
    }),
  },
});

const messaging = createMessagingMemory();
const result = await runLocal(workflow, {
  input: { order: "A-1042", amount: 30 },
  ports: { messaging },
  tools: [refund],
});

console.log(result.status); // "completed"
console.log(messaging.sent); // [{"to": "ops@example.com", "subject": "Refund failed", "payload": {"order": "A-1042", "why": "step refund: tool refund answered with an error: card expired"}}]
