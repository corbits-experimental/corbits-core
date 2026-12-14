// A workflow can start a child it does not hold, named by its address: a
// ref, and the pool it runs in. Whoever serves that ref in that pool runs
// it. Here the triage workflow runs on one worker, and its review step
// names `reviewer` in the `gpu` pool, which only the second worker's
// credential lists. The first worker's credential serves every director,
// yet it lists no pool, so it is never offered the child: a run in a pool
// goes only to an executor whose credential lists that pool.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Review the change you are given in one line.",
});
const triage = defineWorkflow({
  id: "triage",
  steps: { review: run({ ref: "reviewer" }, { pool: "gpu" }) },
});
console.log(triage.directors); // []

await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "op", token: "op" }],
    executor: [
      { id: "main", token: "ex-main", serves: ["*"] },
      { id: "gpu", token: "ex-gpu", serves: ["reviewer"], pools: ["gpu"] },
    ],
  },
});
await using mainWorker = createWorker({
  ...hub.connect("ex-main"),
  directors: [triage],
});
await using gpuWorker = createWorker({
  ...hub.connect("ex-gpu"),
  directors: [reviewer],
  ports: { inference: createInferenceScripted({ script: ["Looks good."] }) },
});

const client = createHubClient(hub.connect("op"));
const triaged = await client.run(triage, { input: "Add pools." });
console.log(triaged.output); // {"review": "Looks good."}

const [child] = Object.values(triaged.state.children);
console.log(child?.pool); // "gpu"
const childEvents = await client.events(child?.childRunId ?? "");
console.log(childEvents.at(-1)?.actor.executorId); // "gpu"
