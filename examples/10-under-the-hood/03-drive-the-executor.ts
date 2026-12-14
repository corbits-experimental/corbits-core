// What `@corbits-experimental/core-local` does for you. The executor runs one run as far
// as it can go, and then returns. The rest is the job of the node: the
// whole deployment the executor works in, such as a hub and its workers,
// or a local runtime. The node starts runs, starts the child runs a run
// asks for, and tells a parent when its child has ended; `serveDuties` does
// those last two. Here a workflow with one child step is driven by hand.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  directorRegistry,
  runReport,
  runStates,
  serveDuties,
  startRun,
} from "@corbits-experimental/core-protocol";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";

const writer = defineAgent({ id: "writer", systemPrompt: "Write." });
const workflow = defineWorkflow({
  id: "pipeline",
  steps: { write: run(writer) },
});

const ports = {
  logStore: createLogStoreMemory(),
  lease: createLeaseMemory(),
  inbox: createInboxMemory(),
  inference: createInferenceScripted({ script: ["A short poem."] }),
};
// The node starts runs and serves their duties with the same ports and
// executor id as its executor.
const node = { ports, executorId: "my-node" };
const executor = createExecutor({
  ...node,
  directors: directorRegistry([workflow]),
});
const runStateReader = runStates(ports.logStore);

await startRun(node, {
  runId: "run-1",
  directorRef: "pipeline",
  trigger: { type: "manual", payload: "a poem" },
});
console.log(await executor.run("run-1")); // {"status": "idle", "head": 4}

// The workflow asked for its child and waits for it: start the child, then
// run it.
const { start: childRunsToStart } = await serveDuties(
  await runStateReader.state("run-1"),
  node,
);
const [childRun] = childRunsToStart;
console.log(childRun && (await executor.run(childRun.runId))); // {"status": "done", "head": 10}

// The child has ended: tell the parent, which can then finish.
if (childRun) {
  await serveDuties(await runStateReader.state(childRun.runId), node);
}
console.log(await executor.run("run-1")); // {"status": "done", "head": 7}
// This is the report that `runLocal` would have returned.
console.log(runReport(await runStateReader.state("run-1")).output); // {"write": "A short poem."}
