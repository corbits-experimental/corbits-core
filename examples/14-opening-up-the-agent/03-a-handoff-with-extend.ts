// One director around another. `extend` wraps a director in a layer. The
// layer sees every cause first, and passes on what it does not handle
// itself with `inner`. Here the layer is a front desk that hands the
// customer from triage to billing in the middle of the conversation, in
// the same run. The new director's hash, tools and modules come from the
// directors it wraps, so none of them is put together by hand.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineModule, type Cause } from "@corbits-experimental/core-protocol";
import { defineAgent, extend } from "@corbits-experimental/core";
import { type } from "arktype";

const transfer = defineTool({
  name: "transfer",
  description: "Hand the customer to billing.",
  handler: () => "Transferred.",
});
const invoices = defineTool({
  name: "invoices",
  description: "The customer's open invoices.",
  handler: () => "One invoice: 5 EUR.",
});

const triage = defineAgent({
  id: "triage",
  systemPrompt: "Find out what the customer needs.",
  tools: [transfer],
  conversation: "open",
});
const billing = defineAgent({
  id: "billing",
  systemPrompt: "Answer questions about invoices.",
  tools: [invoices],
  conversation: "open",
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

const inference = createInferenceScripted({
  script: [
    callTool("transfer"),
    "Billing here. How can I help?",
    "You owe 5 EUR.",
  ],
});
await using runtime = createLocalRuntime({
  tools: [transfer, invoices],
  ports: { inference },
});

console.log(frontDesk.tools?.map((tool) => tool.name)); // ["transfer", "invoices"]
const first = await runtime.run(frontDesk, {
  input: "A question about my bill.",
});
console.log(first.reply); // "Billing here. How can I help?"
await runtime.send(first.runId, "How much do I owe?");
const { reply, state } = await runtime.run(first.runId);
console.log(reply); // "You owe 5 EUR."

// Each request went out under the agent that had the customer.
console.log(inference.requests.map((request) => request.options?.systemPrompt)); // ["Find out what the customer needs.", "Answer questions about invoices.", "Answer questions about invoices."]
console.log(handoff.read(state).switched); // [{"to": "billing"}]
