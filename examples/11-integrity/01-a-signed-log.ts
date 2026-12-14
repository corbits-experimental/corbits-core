// A log can carry its own evidence. Given an integrity scheme, every event
// holds `prev`, a hash of the event before it, so an edit, a removal or a
// change of order shows. Given a signing key as well, every event also
// holds a `proof`: a signature by that key. Only the node holds the key:
// its hub links and signs every event at its door, so a worker sends its
// events bare and is given no scheme and no key.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import {
  createRemotePorts,
  verifyLog,
  type Event,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const crypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto,
  signingKey: await crypto.generateSigningKeyPair(),
});

const agent = defineAgent({ id: "greeter", systemPrompt: "Be brief." });
await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "op", token: "op" }],
    executor: [{ id: "worker", token: "ex", serves: ["*"] }],
  },
  integrity,
});
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [agent],
  ports: { inference: createInferenceScripted({ script: ["Hello!"] }) },
});

const client = createHubClient(hub.connect("op"));
const { runId, status } = await client.run(agent, { input: "Hi." });
console.log(status); // "completed"

// Anyone who holds the log and the node's public key can check the log
// with the scheme alone. Every event names that one key: the hub's door
// admitted it, from the worker its actor names.
const events = await client.events(runId);
const trusted = [integrity.key];
const schemes = [createIntegritySha256({ crypto })];
console.log((await verifyLog(events, { schemes, trusted })).ok); // true
console.log(new Set(events.map((event) => event.proof?.key)).size); // 1

// Rewrite the reply after the fact, and its proof no longer holds.
const rewrittenReply = [{ type: "text" as const, text: "Goodbye!" }];
const tampered = events.map((event) =>
  event.kind === "turn.appended" && event.data.turn.role === "assistant"
    ? {
        ...event,
        data: { turn: { ...event.data.turn, content: rewrittenReply } },
      }
    : event,
);
const tamperedCheck = await verifyLog(tampered, { schemes, trusted });
console.log(tamperedCheck); // {"ok":false,"seq":8,"reason":"seq 8: its proof does not hold"}

// The hub signs only what its door admits. A caller with the operator
// token may append to a log directly, as the conformance suites do, but on
// a node that signs, the door refuses: it would prove what it wrote.
await using remote = createRemotePorts(hub.connect("op"));
const {
  seq: _seq,
  prev: _prev,
  proof: _proof,
  ...runStarted
} = events[0] as Event;
const intruder = { ...runStarted, runId: "intruder" };
const refused = await remote.logStore
  .append({
    runId: intruder.runId,
    expectedSeq: 0,
    lease: 1,
    events: [intruder],
  })
  .catch((error: unknown) => (error as { problem?: unknown }).problem);
console.log(refused); // {"error":"forbidden","detail":"an operator appends no events to a node that signs: its door would prove them as the node's"}
