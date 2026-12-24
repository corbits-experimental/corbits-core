// A plan has a step that sends a message. `p.send` sends it through the
// runtime's messaging port, which is given in `adapters`. Here that port is
// the memory messaging adapter, which only keeps what it is given; a mail
// or HTTP adapter would deliver it. The message step takes the refund's
// failure over, and `failureOf` reads why it failed.

import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import { Failed, tool, type } from "@corbits-experimental/core";
import { failureOf, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const refund = tool({
  name: "refund",
  input: type({ order: "string", amount: "number" }),
  run: () => {
    throw new Failed({ code: "expired", message: "card expired" });
  },
});

const refunding = plan(
  { name: "refund", input: type({ order: "string", amount: "number" }) },
  (p) => {
    const refunded = p.call("refund", refund, p.input, {
      onFailure: "tellOps",
    });
    p.send(
      "tellOps",
      "ops@example.com",
      { order: p.input.order, why: failureOf(refunded).message },
      { subject: "Refund failed" },
    );
  },
);

const messaging = createMessagingMemory();
await using app = testRuntime({ adapters: { messaging } });
const run = await app.start(refunding, { order: "A-1042", amount: 30 });

console.log((await run.settled()).status); // "completed"
console.log(messaging.sent); // [{"to": "ops@example.com", "subject": "Refund failed", "payload": {"order": "A-1042", "why": "step refund: tool refund answered with an error: card expired"}}]
