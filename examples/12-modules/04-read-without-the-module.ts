// A log with a module's events stays readable by anyone. `readRun` without
// the module folds the same built-in state as with it, and lists in
// `unknown` the modules the run declared that the reader does not hold.
// Running a director is another matter. A runtime with no adapter for a
// module's ops will not take a director that uses the module, and it says
// so.

import { createLocalRuntime, runLocal } from "@corbits-experimental/core-local";
import {
  type Director,
  defineModule,
  readRun,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
    },
  },
});

const orderDirector: Director = {
  ref: "order",
  hash: "order-v1",
  modules: [payments],
  decide: (_state, cause) =>
    cause.type === "started"
      ? [payments.ops.charge.issue({ amount: 5 })]
      : payments.ops.charge.outcome(cause)
        ? [{ type: "complete" }]
        : [],
};

const { events } = await runLocal(orderDirector, {
  ports: {
    payments: payments.adapter({
      charge: () => ({ ok: true, output: { chargeId: "ch_1" } }),
    }),
  },
});

const readWithoutPayments = readRun(events);
if (!readWithoutPayments.ok) throw new Error(readWithoutPayments.error.message);
console.log(readWithoutPayments.state.status.status); // "completed"
console.log(readWithoutPayments.unknown); // [{"name": "payments", "version": 1}]
const readWithPayments = readRun(events, { modules: [payments] });
console.log(
  readWithPayments.ok &&
    readWithPayments.state.status.status ===
      readWithoutPayments.state.status.status,
); // true

await using runtime = createLocalRuntime();
try {
  await runtime.start(orderDirector);
} catch (error) {
  console.log((error as Error).message); // "director \"order\" uses payments@1, and no \"payments\" adapter was given"
}
