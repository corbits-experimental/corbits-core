// `POST /work/directors` says what this hub process heard from the
// executors that claim on it: what each credential serves and in which
// pools, the directors its last claim named, and why a claim was refused.
// Each hub process answers from its own memory, so behind several, ask
// each. An operator may ask, and so may an executor trusted with every
// run; one confined to some directors is refused, since the answer names
// runs and executors it cannot see.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Review the change you are given in one line.",
});

await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "op", token: "op" }],
    executor: [
      { id: "gpu", token: "ex-gpu", serves: ["reviewer"], pools: ["gpu"] },
    ],
  },
});
await using worker = createWorker({
  ...hub.connect("ex-gpu"),
  directors: [reviewer],
  ports: { inference: createInferenceScripted({ script: ["Looks good."] }) },
});

const client = createHubClient(hub.connect("op"));
await client.run(reviewer, { input: "Add pools.", pool: "gpu" });

const { executors } = await client.directors();
const [gpu] = executors;
console.log(gpu?.executorId); // "gpu"
console.log(gpu?.pools); // ["gpu"]
console.log(gpu?.directors?.map((director) => director.ref)); // ["reviewer"]
console.log(gpu?.refusals); // []

const confined = createHubClient(hub.connect("ex-gpu"));
const refused = await confined.directors().catch((error: Error) => error);
console.log(refused instanceof Error && refused.message); // "an executor that reaches only the runs it serves may not list who serves what: call it as an operator, or with a credential that serves * and has no scope"
