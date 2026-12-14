// A worker that reaches its hub over WebSocket and encodes in CBOR. The
// hub serves every call of the binding through one entry, whatever carried
// it; a transport beside HTTP is one it is given. The worker's endpoint
// says the transport, and `codec` the encoding: each call carries its
// token and its media type, so nothing about a connection is remembered.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  createHub,
  createServerTransportWebSocket,
} from "@corbits-experimental/core-hub";
import { cborCodec } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const greeter = defineAgent({ id: "greeter", systemPrompt: "Greet." });

const websocket = createServerTransportWebSocket();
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
  transports: [websocket],
});
console.log(websocket.endpoint.startsWith("ws://localhost:")); // true

await using worker = createWorker({
  endpoint: websocket.endpoint,
  token: "ex",
  codec: cborCodec,
  directors: [greeter],
  ports: { inference: createInferenceScripted({ script: ["Hello!"] }) },
});

// The operator API stays JSON over HTTP.
const client = createHubClient(hub.connect("op"));
const { output } = await client.run(greeter, { input: "Good morning." });
console.log(output); // "Hello!"
