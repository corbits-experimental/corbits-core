// One agent around another. `extend` wraps an agent in a layer. The
// layer sees every cause first, and passes on what it does not handle
// itself with `inner`. Here the layer is a front desk that hands the
// customer from triage to billing in the middle of the conversation, in
// the same run. The new agent's hash, tools and modules come from the
// agents it wraps, so none of them is put together by hand.

import {
  agent,
  defineModule,
  extend,
  tool,
  type,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { Cause } from "@corbits-experimental/core-protocol";

const transfer = tool({
  name: "transfer",
  description: "Hand the customer to billing.",
  run: () => "Transferred.",
});
const invoices = tool({
  name: "invoices",
  description: "The customer's open invoices.",
  run: () => "One invoice: 5 EUR.",
});

const triage = agent({
  name: "triage",
  instructions: "Find out what the customer needs.",
  tools: [transfer],
  conversation: true,
});
const billing = agent({
  name: "billing",
  instructions: "Answer questions about invoices.",
  tools: [invoices],
  conversation: true,
});

// Who has the customer is in the log, as the layer's own event.
const handoff = defineModule({
  name: "handoff",
  events: { switched: type({ to: "string" }) },
});
const isTransferResult = (cause: Cause): boolean =>
  cause.type === "outcome" &&
  cause.intent.kind === "intent.tools.run" &&
  cause.intent.data.input.call.name === "transfer";

const frontDesk = extend(triage, {
  id: "desk",
  ref: "desk",
  directors: [billing],
  modules: [handoff],
  decide: ({ state, cause, inner }) => {
    const billingHasCustomer = handoff.read(state).switched.length > 0;
    if (!billingHasCustomer && isTransferResult(cause)) {
      // Billing answers the transfer, so it speaks next.
      const switchToBilling = handoff.events.switched.append({ to: "billing" });
      return [switchToBilling, ...inner(cause, billing)];
    }
    return inner(cause, billingHasCustomer ? billing : triage);
  },
});

await using app = testRuntime({
  replies: [
    transfer.calls(),
    "Billing here. How can I help?",
    "You owe 5 EUR.",
  ],
});

console.log(frontDesk.tools?.map((offered) => offered.name)); // ["transfer", "invoices"]
const chat = app.chat(frontDesk);
console.log(await chat.send("A question about my bill.")); // "Billing here. How can I help?"
console.log(await chat.send("How much do I owe?")); // "You owe 5 EUR."

// Each request went out under the agent that had the customer.
console.log(app.asked.map((request) => request.options?.systemPrompt)); // ["Find out what the customer needs.", "Answer questions about invoices.", "Answer questions about invoices."]
console.log(handoff.read(await chat.run.state()).switched); // [{"to": "billing"}]
