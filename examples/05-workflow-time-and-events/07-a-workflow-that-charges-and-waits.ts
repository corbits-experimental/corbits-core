// A module puts one kind of outside work under one name. Its ops are calls
// the run makes out, and its inputs are events pushed in from outside.
// 12-modules/01-notes covers modules on their own. `flow.call` calls an op
// as it does a tool, and takes `retry` for both. `flow.receive` waits for
// one of the module's inputs, pushed in by whoever has it, here a payment
// provider's webhook, and gives its data.

import { defineModule, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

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

const checkout = workflow({
  name: "checkout",
  version: "1",
  input: type({ amount: "number", currency: "string" }),
  uses: [payments],
  *run(flow, price) {
    const charge = yield* flow.call(payments.ops.charge, price, {
      retry: { attempts: 2, backoff: "10ms" },
    });
    const paid = yield* flow.receive(payments.inputs.settled, {
      where: (receipt) => receipt.paid,
    });
    return { charge, paid };
  },
});

let chargeAttempts = 0;
await using app = testRuntime({
  adapters: {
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
const sale = await app.start(checkout, { amount: 5, currency: "EUR" });
const charged = await sale.settled();
console.log(charged.status, charged.waitingOn); // "waiting input"
console.log((await sale.state()).steps["charge"]?.attempt); // 2

// The provider's webhook pushes a declined attempt, then the payment. The
// `where` lets the first one pass by.
const { settled } = payments.inputs;
await sale.push(settled({ chargeId: "ch_1", paid: false }, { id: "evt_1" }));
await sale.push(settled({ chargeId: "ch_1", paid: true }, { id: "evt_2" }));
const finished = await sale.settled();

console.log(finished.status); // "completed"
console.log(finished.output); // {"charge": {"chargeId": "ch_1"}, "paid": {"chargeId": "ch_1", "paid": true}}
console.log(payments.read(await sale.state()).settled.length); // 2
