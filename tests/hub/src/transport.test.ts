// The binding through each transport and codec the hub ships passes the
// protocol's transport suite (rules `wire.transport.*`): over HTTP in-process and
// over a socket, and over WebSocket, in JSON and in CBOR.

import { expect, test } from "bun:test";
import {
  createServerTransportWebSocket,
  type HubPorts,
} from "@corbits-experimental/core-hub";
import {
  cborCodec,
  createClientTransportHttp,
  createClientTransportWebSocket,
  createRemotePorts,
  jsonCodec,
  RemoteError,
  type ClientTransport,
  type Codec,
  type Presented,
} from "@corbits-experimental/core-protocol";
import {
  live,
  transportCases,
  type TransportPorts,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { memoryHub, OPERATOR, served } from "./index.ts";

const REVOCABLE = "revocable-token-0123456789";

type Carrier = "http" | "http over a socket" | "websocket";

// A hub on `ports`, reached over `carrier` in `codec`, admitting REVOCABLE
// as an operator until it is revoked.
function reached(carrier: Carrier, codec: Codec, ports?: HubPorts) {
  let revoked = false;
  const authenticate = ({ token }: Presented) =>
    !revoked && token === REVOCABLE ? { id: "revocable" } : undefined;
  const websocket = createServerTransportWebSocket();
  const { hub, ports: stores } = memoryHub({
    spill: {},
    authenticate,
    transports: carrier === "websocket" ? [websocket] : [],
    ...(ports === undefined ? {} : { ports }),
  });
  const server = carrier === "http over a socket" ? served(hub) : undefined;
  const endpoint =
    carrier === "websocket"
      ? websocket.endpoint
      : (server?.url ?? hub.connect(OPERATOR).endpoint);
  const fetch = server === undefined ? hub.fetch : undefined;
  const transport: ClientTransport =
    carrier === "websocket"
      ? createClientTransportWebSocket({ endpoint })
      : createClientTransportHttp({ endpoint, ...(fetch ? { fetch } : {}) });
  const port: TransportPorts = {
    remote: (token) => createRemotePorts({ endpoint, token, codec, transport }),
    transport,
    push: stores.inbox.push.bind(stores.inbox),
    operator: OPERATOR,
    revocable: REVOCABLE,
    revoke: () => {
      revoked = true;
    },
  };
  return {
    port,
    stores,
    dispose: async () => {
      await transport[Symbol.asyncDispose]();
      await server?.stop();
      await hub[Symbol.asyncDispose]();
    },
  };
}

const carriers: readonly [Carrier, Codec][] = [
  ["http", jsonCodec],
  ["http over a socket", cborCodec],
  ["websocket", jsonCodec],
  ["websocket", cborCodec],
];

for (const [carrier, codec] of carriers) {
  conformance(
    `${carrier}, ${codec.mediaType} [adapter.remote.transport-cases]`,
    () => {
      const first = reached(carrier, codec);
      const others: (() => Promise<void>)[] = [];
      return Promise.resolve({
        port: first.port,
        another: () => {
          const next = reached(carrier, codec, first.stores);
          others.push(next.dispose);
          return Promise.resolve(next.port);
        },
        dispose: async () => {
          await Promise.all(others.map((dispose) => dispose()));
          await first.dispose();
        },
      });
    },
    transportCases,
  );
}

test("a non-2xx answer rejects with a `RemoteError` naming the operation and the status, and neither its message nor its fields carry the token or the request [wire.token.never-shown][op.remote-error][op.remote-error.no-secret]", async () => {
  const secret = "not-a-hub-token-secret";
  const { port, dispose } = reached("websocket", cborCodec);
  try {
    await using remote = port.remote(secret);
    const error: unknown = await remote.logStore
      .head({ runId: "run-of-the-request" }, live())
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RemoteError);
    expect(error).toMatchObject({ operation: "log-store.head", status: 401 });
    const failure = `${String(error)} ${JSON.stringify(error)}`;
    expect(failure).toContain("401");
    expect(failure).not.toContain(secret);
    expect(failure).not.toContain("run-of-the-request");
  } finally {
    await dispose();
  }
});

const HEAD = {
  operation: "log-store.head",
  mediaType: jsonCodec.mediaType,
  body: jsonCodec.encode({ runId: "r" }),
};

test("a WebSocket transport made with `createServerTransportWebSocket()` and given to `transports` is served when the hub is made, on `localhost` and a port the system picks unless given a `hostname`, its `endpoint` naming that socket once served and not before; a call it receives is answered as the same call handed to the hub's `handle` is [hub.shape.ws][hub.shape.ws.defaults][hub.shape.transports]", async () => {
  const websocket = createServerTransportWebSocket();
  const given = createServerTransportWebSocket({ hostname: "127.0.0.1" });
  expect(() => websocket.endpoint).toThrow("not served yet");
  const { hub } = memoryHub({ transports: [websocket, given] });
  await using _ = hub;
  const { endpoint } = websocket;
  expect(endpoint).toMatch(/^ws:\/\/localhost:[1-9]\d*$/u);
  expect(given.endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:[1-9]\d*$/u);
  await using transport = createClientTransportWebSocket({ endpoint });
  const carried = await transport.call(HEAD, OPERATOR, live());
  const handed = await hub.handle(HEAD, { token: OPERATOR }, live());
  expect(jsonCodec.decode(carried.body ?? new Uint8Array())).toBe(0);
  expect(carried).toEqual(handed);
});

test("disposing the hub answers the long poll it holds open and stops its transports: their connections close and their `endpoint` names no socket [hub.shape.dispose]", async () => {
  const websocket = createServerTransportWebSocket();
  const { hub } = memoryHub({ transports: [websocket] });
  const socket = new WebSocket(websocket.endpoint);
  const closed = new Promise((resolve) => {
    socket.addEventListener("close", resolve);
  });
  await new Promise((resolve) => {
    socket.addEventListener("open", resolve);
  });
  const claim = { ...HEAD, operation: "work.claim" };
  const body = jsonCodec.encode({ format: 1, max: 1, waitMs: 20_000 });
  const held = hub.handle({ ...claim, body }, { token: OPERATOR }, live());
  await Bun.sleep(20);
  await hub[Symbol.asyncDispose]();
  expect((await held).status).toBe(200);
  await closed;
  expect(() => websocket.endpoint).toThrow("not served yet");
});
