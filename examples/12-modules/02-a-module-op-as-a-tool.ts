// A module's op can be a model's tool. `asTool` offers it, with the op's
// input type as the tool's schema. When the model calls it, the log records
// the module's own intent, not a tool call, and the adapter given under the
// module's name serves it. Its outcome is the tool's result. Arguments that
// do not fit the op are a tool error that the model reads, and neither
// access nor the adapter is asked.

import { callTool, runLocal } from "@corbits-experimental/core-local";
import {
  ofKind,
  toolResults,
  defineModule,
} from "@corbits-experimental/core-protocol";
import { asTool, defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number > 0", currency: "'EUR' | 'USD'" }),
      output: type({ chargeId: "string" }),
    },
  },
});

const cashier = defineAgent({
  id: "cashier",
  systemPrompt: "Charge the customer what they owe.",
  tools: [asTool(payments.ops.charge, { description: "Charge a card." })],
});

const result = await runLocal(cashier, {
  input: "Charge me five euros.",
  ports: {
    payments: payments.adapter({
      charge: ({ amount, currency }) => ({
        ok: true,
        output: { chargeId: `ch_${String(amount)}${currency}` },
      }),
    }),
  },
  script: [
    callTool("charge", { amount: 5, currency: "GBP" }),
    callTool("charge", { amount: 5, currency: "EUR" }),
    "Charged.",
  ],
});

console.log(result.status); // "completed"
console.log(toolResults(result.state).map((toolResult) => toolResult.text)); // ["charge: currency must be \"EUR\" or \"USD\" (was \"GBP\")", "{\"chargeId\":\"ch_5EUR\"}"]
const moduleEventKinds = result.events
  .map((event) => event.kind)
  .filter((kind) => kind.includes(":"));
console.log(moduleEventKinds); // ["intent.payments:charge", "outcome.payments:charge"]
const accessChecks = ofKind(result.events, "intent.access.decide");
console.log(accessChecks.length); // 1
