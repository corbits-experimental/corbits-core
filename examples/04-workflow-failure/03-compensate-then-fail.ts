// A failure that `catch` takes counts as handled, so the workflow can go on
// and complete. Sometimes what was done must only be taken back, and the
// work must still fail. Here a declined card must release the stock the
// order reserved, and the order must not complete. For that the
// reservation says how to take it back, with `undo`. When a later step
// fails, the undo runs, and then the run fails with that step's own error,
// its message and code unchanged. So a parent workflow that runs this order
// sees the same code. When the card is paid, nothing is taken back.

import {
  Failed,
  tool,
  type,
  workflow,
  type Run,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const reserve = tool({ name: "reserve", run: () => "held" });
// A crash in the middle of an undo has it done again, so doing it twice has
// to do no harm, and `idempotent` says so.
const release = tool({
  name: "release",
  idempotent: true,
  run: () => "released",
});
const charge = tool({
  name: "charge",
  input: type({ cents: "number" }),
  run: ({ cents }) => {
    if (cents > 10_000) {
      throw new Failed({ code: "declined", message: "card declined" });
    }
    return { chargeId: "ch_1" };
  },
});

const order = workflow({
  name: "order",
  version: "1",
  input: type({ cents: "number" }),
  uses: [reserve, release, charge],
  *run(flow, { cents }) {
    yield* flow.call(reserve, {}, { undo: () => flow.call(release, {}) });
    return yield* flow.call(charge, { cents });
  },
});
const stepPhases = async (orderRun: Run): Promise<string[]> =>
  Object.values((await orderRun.state()).steps).map(
    (step) => `${step.stepId} ${step.phase}`,
  );

await using app = testRuntime();

const declined = await app.start(order, { cents: 40_000 });
const { status, error } = await declined.settled();
console.log(await stepPhases(declined)); // ["reserve completed", "charge failed", "undo-reserve completed"]
console.log(status); // "failed"
console.log(error?.code, error?.message); // "declined card declined"

const paid = await app.start(order, { cents: 4000 });
console.log(await paid.output()); // {"chargeId": "ch_1"}
console.log(await stepPhases(paid)); // ["reserve completed", "charge completed"]
