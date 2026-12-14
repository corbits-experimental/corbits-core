// Two clocks a deployment sets. `scheduleToStartMs` bounds how long a run's
// work may wait for an executor: here no worker lists the `gpu` pool, so the
// hub fails the review child `schedule-to-start-exceeded` once 200 ms pass,
// and the workflow fails with it, instead of waiting forever. `lingerMs`
// lets a worker keep a run's lease for a while after it comes to rest, so a
// conversation's next message is taken at once, under the same lease, with
// no new claim.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const triage = defineWorkflow({
  id: "triage",
  steps: {
    review: run({ ref: "reviewer" }, { pool: "gpu", scheduleToStartMs: 200 }),
  },
});
const cook = defineAgent({
  id: "cook",
  systemPrompt: "Help the user decide what to cook. Be brief.",
  conversation: "open",
});

await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "op", token: "op" }],
    executor: [{ id: "main", token: "ex", serves: ["*"] }],
  },
});
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [triage, cook],
  ports: {
    inference: createInferenceScripted({
      script: ["Pasta or rice?", "Pesto it is."],
    }),
  },
  lingerMs: 1_000,
});

const client = createHubClient(hub.connect("op"));
const triaged = await client.run(triage, { input: "Add pools." });
const [child] = Object.values(triaged.state.children);
console.log(triaged.status, child?.error?.code); // "failed schedule-to-start-exceeded"

const { runId } = await client.run(cook, { input: "Hello!" });
await client.send(runId, "Pasta, with pesto.");
const { reply } = await client.run(runId);
console.log(reply); // "Pesto it is."
const leases = (await client.events(runId))
  .filter((event) => event.kind === "turn.appended")
  .map((event) => event.actor.lease);
console.log(new Set(leases).size); // 1
