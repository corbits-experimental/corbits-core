// What a runtime does for you. The executor runs one run as far
// as it can go, and then returns. The rest is the job of the node: the
// whole deployment the executor works in, such as a hub and its workers,
// or a local runtime. The node starts runs, starts the child runs a run
// asks for, and tells a parent when its child has ended; `serveDuties` does
// those last two. Here a workflow with one child step is driven by hand.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createExecutor } from "@corbits-experimental/core-executor";
import { agent, memory, type, workflow } from "@corbits-experimental/core";
import {
  directorRegistry,
  runReport,
  runStates,
  serveDuties,
  startRun,
} from "@corbits-experimental/core-protocol";

const writer = agent({ name: "writer", instructions: "Write." });
const pipeline = workflow({
  name: "pipeline",
  version: "1",
  input: type("string"),
  uses: [writer],
  *run(flow, subject) {
    return { write: yield* flow.child(writer, subject) };
  },
});

const ports = {
  ...memory(),
  inference: createInferenceScripted({ script: ["A short poem."] }),
};
// The node starts runs and serves their duties with the same ports and
// executor id as its executor.
const node = { ports, executorId: "my-node" };
const executor = createExecutor({
  ...node,
  directors: directorRegistry([pipeline]),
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
console.log(childRun && (await executor.run(childRun.runId))); // {"status": "done", "head": 8}

// The child has ended: tell the parent, which can then finish.
if (childRun) {
  await serveDuties(await runStateReader.state(childRun.runId), node);
}
console.log(await executor.run("run-1")); // {"status": "done", "head": 7}
// This is what `run.settled()` reads.
console.log(runReport(await runStateReader.state("run-1")).output); // {"write": "A short poem."}
