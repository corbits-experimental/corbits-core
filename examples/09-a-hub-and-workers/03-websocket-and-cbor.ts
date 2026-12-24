// A worker that reaches its hub over WebSocket and encodes in CBOR. The
// hub serves every call of the binding through one entry, whatever carried
// it; a transport beside HTTP is one it is given. The address the worker is
// given says the transport, and `codec` the encoding: each call carries its
// token and its media type, so nothing about a connection is remembered.

import { createServerTransportWebSocket } from "@corbits-experimental/core-hub";
import { agent, memory } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { scripted } from "@corbits-experimental/core/testing";
import { cborCodec } from "@corbits-experimental/core-protocol";

const greeter = agent({ name: "greeter", instructions: "Greet." });

const websocket = createServerTransportWebSocket();
await using here = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: { worker: { token: "ex", serves: [greeter] } },
  transports: [websocket],
});
console.log(websocket.endpoint.startsWith("ws://localhost:")); // true

await using cborWorker = worker({
  hub: websocket.endpoint,
  token: "ex",
  codec: cborCodec,
  uses: [greeter],
  inference: scripted(["Hello!"]),
});

// The operator API stays JSON over HTTP.
const app = connect({ hub: here.url, token: "op" });
const run = await app.start(greeter, "Good morning.");
console.log(await run.output()); // "Hello!"
