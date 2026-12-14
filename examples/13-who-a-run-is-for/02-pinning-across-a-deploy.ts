// A deploy while runs are still going. A refund waits for a person under
// version 1 of its workflow when version 2 ships. The new runtime keeps
// version 1 in `previous`, so that refund finishes as it began, while new
// refunds start on version 2. If version 1 were left out of `previous`,
// version 2 would take over the waiting run, and its log would record the
// change.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineWorkflow, tool } from "@corbits-experimental/core";

const approve = defineTool({
  name: "approve",
  handler: () => ({ pending: { request: "Refund this?" } }),
});
const notify = defineTool({ name: "notify", handler: () => "sent" });

const refundV1 = defineWorkflow({
  id: "refund",
  steps: { approve: tool("approve") },
});
const refundV2 = defineWorkflow({
  id: "refund",
  steps: {
    approve: tool("approve"),
    notify: tool("notify", { after: ["approve"] }),
  },
});

// Stores both runtimes share, as a database would across a deploy.
const ports = {
  logStore: createLogStoreMemory(),
  lease: createLeaseMemory(),
  inbox: createInboxMemory(),
};

const oldRuntime = createLocalRuntime({ ports, tools: [approve] });
const waiting = await oldRuntime.run(refundV1, { input: "Order 7" });
const [approvalGate] = waiting.gates;
await oldRuntime[Symbol.asyncDispose](); // the deploy

await using newRuntime = createLocalRuntime({
  ports,
  directors: [refundV2],
  previous: [refundV1],
  tools: [approve, notify],
});
await newRuntime.answer(approvalGate, { content: "yes", principal: "pat" });
const finished = await newRuntime.run(waiting.runId);
const newRun = await newRuntime.run(refundV2, { input: "Order 8" });

const versionOf = (hash?: string) => (hash === refundV1.hash ? "v1" : "v2");
console.log(finished.status); // "completed"
console.log(Object.keys(finished.state.steps)); // ["approve"]
console.log(versionOf(finished.state.status.directorHash)); // "v1"
console.log(versionOf(newRun.state.status.directorHash)); // "v2"
