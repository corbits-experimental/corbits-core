// A log can carry its own evidence. Given an integrity scheme, every event
// holds `prev`, a hash of the event before it, so an edit, a removal or a
// change of order shows. Given a signing key as well, every event also
// holds a `proof`: a signature by that key. Only the node holds the key:
// its hub links and signs every event at its door, so a worker sends its
// events bare and is given no scheme and no key.

import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { agent, memory, type Event } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import {
  createRemotePorts,
  verifyLog,
} from "@corbits-experimental/core-protocol";

const crypto = createCryptoWebcrypto();
const integrity = createIntegritySha256({
  crypto,
  signingKey: await crypto.generateSigningKeyPair(),
});

const greeter = agent({ name: "greeter", instructions: "Be brief." });
await using node = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: { worker: { token: "ex", serves: [greeter] } },
  integrity,
});
await using helper = worker({
  hub: node.url,
  token: "ex",
  uses: [greeter],
  inference: scripted(["Hello!"]),
});

const app = connect({ hub: node.url, token: "op" });
const run = await app.start(greeter, "Hi.");
console.log((await run.settled()).status); // "completed"

// Anyone who holds the log and the node's public key can check the log
// with the scheme alone. Every event names that one key: the hub's door
// admitted it, from the worker its actor names. `stored` gives the events
// as they were signed.
const events = await run.log({ stored: true });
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
console.log(tamperedCheck); // {"ok":false,"seq":6,"reason":"seq 6: its proof does not hold"}

// The hub signs only what its door admits. A caller with the operator
// token may append to a log directly, as the conformance suites do, but on
// a node that signs, the door refuses: it would prove what it wrote.
await using remote = createRemotePorts({ endpoint: node.url, token: "op" });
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
