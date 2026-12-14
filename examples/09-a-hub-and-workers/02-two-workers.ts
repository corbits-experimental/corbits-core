// Two workers share one hub, and each holds different directors. A
// director is what a run runs, such as an agent or a workflow. Each worker
// claims only runs of the directors it holds, so a run of the greeter goes
// to the worker that has the greeter. Each worker also brings its own
// ports, here a model of its own. Each worker has its own credential,
// which names its executor and the directors whose runs it may touch: every
// event's `actor` names the executor that appended it.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const greeter = defineAgent({ id: "greeter", systemPrompt: "Greet." });
const translator = defineAgent({
  id: "translator",
  systemPrompt: "Translate into French.",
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
      { id: "worker-en", token: "ex-en", serves: ["greeter"] },
      { id: "worker-fr", token: "ex-fr", serves: ["translator"] },
    ],
  },
});
await using englishWorker = createWorker({
  ...hub.connect("ex-en"),
  directors: [greeter],
  ports: { inference: createInferenceScripted({ script: ["Hello!"] }) },
});
await using frenchWorker = createWorker({
  ...hub.connect("ex-fr"),
  directors: [translator],
  ports: { inference: createInferenceScripted({ script: ["Bonjour !"] }) },
});

const client = createHubClient(hub.connect("op"));
const greeted = await client.run(greeter, { input: "Good morning." });
const translated = await client.run(translator, { input: "Good morning." });
console.log(greeted.output, translated.output); // "Hello! Bonjour !"
console.log((await client.events(greeted.runId)).at(-1)?.actor.executorId); // "worker-en"
console.log((await client.events(translated.runId)).at(-1)?.actor.executorId); // "worker-fr"
