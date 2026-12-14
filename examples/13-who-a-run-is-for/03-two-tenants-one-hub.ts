// One hub, two tenants. The application in front of the hub already knows
// who is calling, from its own sessions. `authenticate` passes that on to
// the hub: the caller's id, and a `scope` of labels. Every run a caller
// starts carries its scope as labels, and the caller can see, answer and
// cancel only runs that carry it. To that caller, any other run does not
// exist.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

// The application's sessions: whatever identifies a person in your product.
const sessions = new Map([
  ["session-ann", { id: "ann", tenant: "acme" }],
  ["session-gus", { id: "gus", tenant: "globex" }],
]);

const agent = defineAgent({ id: "greeter", systemPrompt: "Be brief." });
await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  // The worker still holds a static token; people come through sessions.
  tokens: { executor: [{ id: "worker", token: "ex", serves: ["*"] }] },
  authenticate: ({ token }) => {
    const session = sessions.get(token ?? "");
    if (session === undefined) return { refused: "the session has ended" };
    return { id: session.id, scope: { tenant: session.tenant } };
  },
});
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [agent],
  ports: { inference: createInferenceScripted({ script: ["Hello, Ann!"] }) },
});

const annClient = createHubClient(hub.connect("session-ann"));
const gusClient = createHubClient(hub.connect("session-gus"));

const annRun = await annClient.run(agent, { runId: "ann-1", input: "Hi." });
console.log(annRun.output); // "Hello, Ann!"
console.log(annRun.state.status.principal); // "ann"
console.log(annRun.state.status.labels); // {"tenant":"acme","run.root":"ann-1"}

// To the other tenant the run is not there.
console.log((await gusClient.runs()).runs.length); // 0
const notFound = await gusClient
  .state(annRun.runId)
  .catch((error: Error) => error.message);
console.log(notFound); // "no such run ann-1"
const posingAsAcme = gusClient.start("greeter", { labels: { tenant: "acme" } });
console.log(await posingAsAcme.catch((error: Error) => error.message)); // "label tenant is globex for this caller"

// A session the application does not know is refused with the reason that
// `authenticate` gave. If it returned nothing, the hub would answer a bare
// 401.
const endedSession = await createHubClient(hub.connect("session-old"))
  .runs()
  .catch((error: Error) => error);
console.log(endedSession instanceof Error && endedSession.message); // "the session has ended"
