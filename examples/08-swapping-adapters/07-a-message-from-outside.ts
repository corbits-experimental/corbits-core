// A message from outside the process. `messaging-http` turns a message
// posted over HTTP into an input of the run it belongs to, and pushes it to
// the inbox that the run reads. Its `resolveRun` finds that run; here it
// maps each sender to their open conversation. A message from someone with
// no conversation is turned away.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createMessagingHttp } from "@corbits-experimental/core-adapter-messaging-http";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "concierge",
  systemPrompt: "Book tables for the user. Be brief.",
  conversation: "open",
});

// The runtime's own inbox and blob store, which a posted message and its
// attachments go to.
const inbox = createInboxMemory();
const blobs = createBlobsMemory();
const runIdBySender = new Map<string, string>();
const messaging = createMessagingHttp({
  inbox,
  blobs,
  resolveRun: (message) => runIdBySender.get(message.from ?? ""),
});
await using runtime = createLocalRuntime({
  ports: { inbox, blobs, messaging },
  script: ["For how many?", "Booked: a table for 2 at 8."],
});
await using server = Bun.serve({ port: 0, fetch: messaging.receive });

// A messaging adapter can only continue a run, so the run is started here.
const { runId } = await runtime.run(agent, {
  input: "A table tonight, please.",
});
runIdBySender.set("ada@example.com", runId);

// The body of each post is an `InboundMessage`.
const fromAda = await fetch(server.url, {
  method: "POST",
  body: JSON.stringify({ from: "ada@example.com", content: "Two, at 8." }),
});
const fromBob = await fetch(server.url, {
  method: "POST",
  body: JSON.stringify({ from: "bob@example.com", content: "Me too!" }),
});
console.log([fromAda.status, fromBob.status]); // [202, 404]

console.log((await runtime.run(runId)).reply); // "Booked: a table for 2 at 8."
