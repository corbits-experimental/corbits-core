// A module puts one kind of outside work under one name. Its ops are calls
// the run makes out, and its inputs are events pushed in from outside.
// 12-modules/01-notes covers modules on their own. A workflow uses a module
// through two kinds of step. `call` calls an op with the step's input, and
// the op's output becomes the step's output; it takes `retry` as a tool
// step does. `receive` waits for one of the module's inputs, pushed in by
// whoever has it, here a payment provider's webhook. The data of that input
// becomes the step's output.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule } from "@corbits-experimental/core-protocol";
import { call, defineWorkflow, receive } from "@corbits-experimental/core";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number", currency: "string" }),
      output: type({ chargeId: "string" }),
      // It is safe to call again, because the provider charges once for
      // each key (12-modules/03-a-module-by-hand).
      idempotent: true,
    },
  },
  inputs: { settled: type({ chargeId: "string", paid: "boolean" }) },
});

const checkout = defineWorkflow({
  id: "checkout",
  steps: {
    charge: call(payments.ops.charge, {
      retry: { attempts: 2, backoffMs: 10 },
    }),
    // It reads nothing of the charge, so only `after` makes it wait for the
    // charge to be made.
    paid: receive(payments.inputs.settled, {
      after: ["charge"],
      where: (receipt) => receipt.paid,
    }),
  },
});

let chargeAttempts = 0;
await using runtime = createLocalRuntime({
  ports: {
    payments: payments.adapter({
      charge: () => {
        chargeAttempts += 1;
        return chargeAttempts === 1
          ? { ok: false, error: { message: "provider busy" } }
          : { ok: true, output: { chargeId: "ch_1" } };
      },
    }),
  },
});
const charged = await runtime.run(checkout, {
  input: { amount: 5, currency: "EUR" },
});
console.log(charged.status, charged.waitingOn); // "running input"
console.log(charged.state.steps["charge"]?.attempt); // 2

// The provider's webhook pushes a declined attempt, then the payment. The
// `where` lets the first one pass by.
const chargeId = "ch_1";
await runtime.push(
  charged.runId,
  payments.inputs.settled({ chargeId, paid: false }, { id: "evt_1" }),
);
await runtime.push(
  charged.runId,
  payments.inputs.settled({ chargeId, paid: true }, { id: "evt_2" }),
);
const finished = await runtime.run(charged.runId);

console.log(finished.status); // "completed"
console.log(finished.output); // {"charge": {"chargeId": "ch_1"}, "paid": {"chargeId": "ch_1", "paid": true}}
console.log(payments.read(finished.state).settled.length); // 2
