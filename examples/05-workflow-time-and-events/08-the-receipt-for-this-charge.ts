// A `receive` step takes an `input` like any step, and its `where` gets
// both the data that arrived and that input. So a step can wait for the
// receipt of its own charge, and leave another charge's receipt for
// whoever waits on that one.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import {
  call,
  defineWorkflow,
  from,
  receive,
} from "@corbits-experimental/core";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});

const checkout = defineWorkflow({
  id: "checkout",
  steps: {
    charge: call(payments.ops.charge),
    paid: receive(payments.inputs.settled, {
      input: from("steps.charge.output.chargeId"),
      where: (receipt, chargeId: string) =>
        receipt.chargeId === chargeId && receipt.paid,
    }),
  },
  output: from("steps.paid.output"),
});

await using runtime = createLocalRuntime({
  ports: {
    payments: payments.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch_7" } }),
    }),
  },
});
const { runId } = await runtime.run(checkout, { input: { amount: 5 } });

// Another charge's receipt, then this one's.
const settled = payments.inputs.settled;
await runtime.push(
  runId,
  settled({ chargeId: "ch_3", paid: true }, { id: "evt_1" }),
);
await runtime.push(
  runId,
  settled({ chargeId: "ch_7", paid: true }, { id: "evt_2" }),
);
const finished = await runtime.run(runId);

console.log(finished.status); // "completed"
console.log(finished.output); // {"chargeId": "ch_7", "paid": true}
console.log(finished.state.steps["paid"]?.inputId); // "payments:evt_2"
