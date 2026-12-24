// A module's op can be a model's tool. `asTool` offers it, with the op's
// input type as the tool's schema. When the model calls it, the log records
// the module's own intent, not a tool call, and the adapter given under the
// module's name serves it. Its outcome is the tool's result. Arguments that
// do not fit the op are a tool error that the model reads, and neither
// access nor the adapter is asked.

import {
  agent,
  asTool,
  defineModule,
  ofKind,
  toolResults,
  type,
} from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number > 0", currency: "'EUR' | 'USD'" }),
      output: type({ chargeId: "string" }),
    },
  },
});

const cashier = agent({
  name: "cashier",
  instructions: "Charge the customer what they owe.",
  tools: [asTool(payments.ops.charge, { description: "Charge a card." })],
});

await using app = testRuntime({
  adapters: {
    payments: payments.adapter({
      charge: ({ amount, currency }) => ({
        ok: true,
        output: { chargeId: `ch_${String(amount)}${currency}` },
      }),
    }),
  },
  replies: [
    calls("charge", { amount: 5, currency: "GBP" }),
    calls("charge", { amount: 5, currency: "EUR" }),
    "Charged.",
  ],
});
const run = await app.start(cashier, "Charge me five euros.");

console.log((await run.settled()).status); // "completed"
const results = toolResults(await run.state());
console.log(results.map((result) => result.text)); // ["charge: currency must be \"EUR\" or \"USD\" (was \"GBP\")", "{\"chargeId\":\"ch_5EUR\"}"]
const events = await run.log();
const moduleEventKinds = events
  .map((event) => event.kind)
  .filter((kind) => kind.includes(":"));
console.log(moduleEventKinds); // ["intent.payments:charge", "outcome.payments:charge"]
const accessChecks = ofKind(events, "intent.access.decide");
console.log(accessChecks.length); // 1
