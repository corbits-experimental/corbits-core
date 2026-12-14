// The WebSocket transport's connection (rules `wire.ws.*`) on a hub: a client
// makes its calls on one, opened when it calls and again after it closed,
// and a cancel frame abandons its call.

import { expect, test } from "bun:test";
import {
  createServerTransportWebSocket,
  type HubPorts,
} from "@corbits-experimental/core-hub";
import {
  createBlobsMemory,
  createClientTransportWebSocket,
  createRemotePorts,
  decodeFrame,
  encodeFrame,
  jsonCodec,
} from "@corbits-experimental/core-protocol";
import {
  acquire,
  EXECUTOR,
  live,
  memoryHub,
  memoryPorts,
  start,
} from "./index.ts";

// A hub served over WebSocket, a connection's puts held to `maxUnreadBytes`
// unread.
function hubWith(ports: HubPorts, maxUnreadBytes?: number) {
  const websocket = createServerTransportWebSocket(
    maxUnreadBytes === undefined ? {} : { maxUnreadBytes },
  );
  const { hub } = memoryHub({ ports, transports: [websocket] });
  return { hub, websocket };
}

const HEAD = {
  operation: "log-store.head",
  mediaType: jsonCodec.mediaType,
  body: jsonCodec.encode({ runId: "r" }),
};

test("a WebSocket client opens its connection at a call, not when it is made: made for an endpoint nothing serves, its call rejects with `no connection` [wire.ws.connection]", async () => {
  const { hub, websocket } = hubWith(memoryPorts());
  const { endpoint } = websocket;
  await hub[Symbol.asyncDispose]();
  await using transport = createClientTransportWebSocket({ endpoint });
  const call = transport.call(HEAD, EXECUTOR, live());
  await expect(call).rejects.toThrow("no connection");
});

test("a WebSocket client makes its calls on one connection, and a call in flight when the connection closes rejects: two puts it makes at once are held together to one connection's bound of unread bytes, both reject when the node closes the connection over it, and its next call opens another connection and is answered [wire.ws.connection][wire.ws.connection.in-flight]", async () => {
  // A store whose puts never read their bytes.
  const blobs = { ...createBlobsMemory(), put: () => new Promise(() => {}) };
  const ports = { ...memoryPorts(), blobs } as HubPorts;
  const { hub, websocket } = hubWith(ports, 1024);
  await using _ = hub;
  const runId = await start(hub);
  await acquire(hub, runId);
  const { endpoint } = websocket;
  await using remote = createRemotePorts({ endpoint, token: EXECUTOR });
  // 600 bytes are under the bound and 1,200 over it.
  const put = () =>
    remote.blobs
      .put({
        runId,
        size: 600,
        bytes: new Blob([new Uint8Array(600)]).stream(),
      })
      .then(
        () => "answered",
        (error: Error) => error.message,
      );
  const closed = `the connection to ${endpoint} closed: code 1008`;
  expect(await Promise.all([put(), put()])).toEqual([closed, closed]);
  expect(await remote.logStore.head({ runId })).toBe(1);
});

test("a cancel frame abandons the call of its id and its answer is not sent: of two claims held on one connection, the one cancelled is never answered, and the other is, once a run starts, as is a call made after [wire.ws.cancel]", async () => {
  const { hub, websocket } = hubWith(memoryPorts());
  await using _ = hub;
  const socket = new WebSocket(websocket.endpoint);
  socket.binaryType = "arraybuffer";
  await new Promise((resolve) => {
    socket.addEventListener("open", resolve);
  });
  const answers: number[] = [];
  const { promise: last, resolve } = Promise.withResolvers<void>();
  socket.addEventListener("message", ({ data }) => {
    const frame = decodeFrame(new Uint8Array(data as ArrayBuffer));
    if (frame.type === "answer") answers.push(frame.id);
    if (frame.id === 3) resolve();
  });
  const call = (id: number, operation: string, value: unknown) => {
    const body = jsonCodec.encode(value);
    const { mediaType } = jsonCodec;
    const token = EXECUTOR;
    const frame = { type: "call", id, operation, mediaType, token, body };
    socket.send(encodeFrame(frame as Parameters<typeof encodeFrame>[0]));
  };
  const claim = { format: 1, max: 1, waitMs: 20_000 };
  call(1, "work.claim", claim);
  call(2, "work.claim", claim);
  socket.send(encodeFrame({ type: "cancel", id: 1 }));
  await Bun.sleep(20);
  const runId = await start(hub);
  await Bun.sleep(20);
  call(3, "log-store.head", { runId });
  await last;
  expect(answers).toEqual([2, 3]);
  socket.close();
});

test("a cancel frame abandons its call as a request that went away: the store reading a cancelled put sees the call's signal abort [wire.ws.cancel]", async () => {
  const { promise: began, resolve: begin } = Promise.withResolvers<void>();
  const { promise: aborted, resolve: abort } = Promise.withResolvers<string>();
  const put = (_req: unknown, signal?: AbortSignal) => {
    signal?.addEventListener("abort", () => {
      abort("aborted");
    });
    begin();
    return new Promise<never>(() => {});
  };
  const ports = { ...memoryPorts(), blobs: { ...createBlobsMemory(), put } };
  const { hub, websocket } = hubWith(ports);
  await using _ = hub;
  const runId = await start(hub);
  await acquire(hub, runId);
  const socket = new WebSocket(websocket.endpoint);
  await new Promise((resolve) => {
    socket.addEventListener("open", resolve);
  });
  const body = jsonCodec.encode({ runId, size: 4096 });
  const { mediaType } = jsonCodec;
  const call = { id: 1, operation: "blobs.put", mediaType, body };
  socket.send(encodeFrame({ type: "call", ...call, token: EXECUTOR }));
  await began;
  socket.send(encodeFrame({ type: "cancel", id: 1 }));
  expect(await aborted).toBe("aborted");
  socket.close();
});
