// A deploy while runs are still going. A refund waits for a person under
// version 1 of its workflow when version 2 ships. Version 2 keeps version 1
// in its `previous`, so that refund finishes as it began, while new
// refunds start on version 2. If version 1 were left out of `previous`,
// version 2 would take over the waiting run, and `onWarning` would be told.
// A version 2 that began with other steps could not go on from its log, and
// the refund would stop at a gate.

import { memory, tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const notify = tool({ name: "notify", run: () => "sent" });

const refundV1 = workflow({
  name: "refund",
  version: "1",
  input: type("string"),
  uses: [],
  *run(flow, order) {
    yield* flow.approve("approve", `Refund ${order}?`);
  },
});
const refundV2 = workflow({
  name: "refund",
  version: "2",
  input: type("string"),
  uses: [notify],
  previous: [refundV1],
  *run(flow, order) {
    yield* flow.approve("approve", `Refund ${order}?`);
    yield* flow.call(notify, {});
  },
});

// Stores both runtimes share, as a database would across a deploy.
const stores = memory();

const oldApp = testRuntime({ stores });
const waiting = await oldApp.start(refundV1, "Order 7");
await waiting.gate("approve");
await oldApp[Symbol.asyncDispose](); // the deploy

await using newApp = testRuntime({ stores, uses: [refundV2] });
const refund = newApp.open(refundV2, waiting.id);
await (await refund.gate("approve")).approve({ principal: "pat" });
const { status } = await refund.settled();
const newRefund = await newApp.start(refundV2, "Order 8");
await newRefund.gate("approve");

const oldState = await refund.state();
const newState = await newRefund.state();
const versionOf = (hash?: string) => (hash === refundV1.hash ? "v1" : "v2");
console.log(status); // "completed"
console.log(Object.keys(oldState.steps)); // ["approve"]
console.log(versionOf(oldState.status.directorHash)); // "v1"
console.log(versionOf(newState.status.directorHash)); // "v2"
