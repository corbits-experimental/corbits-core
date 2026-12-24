// A message from outside the process. `messaging-http` turns a message
// posted over HTTP into an input of the run it belongs to, and pushes it to
// the inbox that the run reads. Its `resolveRun` finds that run; here it
// maps each sender to their open conversation. A message from someone with
// no conversation is turned away.

import { createMessagingHttp } from "@corbits-experimental/core-adapter-messaging-http";
import { agent, memory } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const concierge = agent({
  name: "concierge",
  instructions: "Book tables for the user. Be brief.",
  conversation: true,
});

// A posted message goes to the runtime's own inbox, and its attachments to
// the runtime's own blob store.
const stores = memory();
const runIdBySender = new Map<string, string>();
const messaging = createMessagingHttp({
  inbox: stores.inbox,
  blobs: stores.blobs,
  resolveRun: (message) => runIdBySender.get(message.from ?? ""),
});
await using app = testRuntime({
  stores,
  adapters: { messaging },
  replies: ["For how many?", "Booked: a table for 2 at 8."],
});
await using server = Bun.serve({ port: 0, fetch: messaging.receive });

// A messaging adapter can only continue a run, so the run is started here.
const chat = app.chat(concierge);
await chat.send("A table tonight, please.");
runIdBySender.set("ada@example.com", chat.id);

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

// The message did not come through `chat.send`, so the run is asked for
// what it said to it.
console.log((await chat.run.settled()).reply); // "Booked: a table for 2 at 8."
