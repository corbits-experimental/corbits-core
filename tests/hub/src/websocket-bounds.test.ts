// The WebSocket transport's bounds (rules `wire.ws.*`), on a raw socket: a
// data frame over 64 KiB closes the connection, and so do more bytes of
// puts than the node holds unread for one connection.

import { expect, test } from "bun:test";
import {
  createServerTransportWebSocket,
  type HubPorts,
} from "@corbits-experimental/core-hub";
import {
  createBlobsMemory,
  createClientTransportWebSocket,
  encodeFrame,
  type Blobs,
} from "@corbits-experimental/core-protocol";
import { acquire, EXECUTOR, memoryHub, memoryPorts, start } from "./index.ts";

const encoder = new TextEncoder();

// A socket open on `endpoint`, and the close it will see.
async function opened(
  endpoint: string,
): Promise<{ socket: WebSocket; closed: Promise<number> }> {
  const socket = new WebSocket(endpoint);
  socket.binaryType = "arraybuffer";
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener("close", ({ code }) => {
      resolve(code);
    });
  });
  await new Promise((resolve) => {
    socket.addEventListener("open", resolve);
  });
  return { socket, closed };
}

// A store whose puts never read their bytes, as one stalled behind a slow
// disk.
function stalled(): Blobs {
  return { ...createBlobsMemory(), put: () => new Promise(() => {}) };
}

function hubWith(ports: HubPorts, maxUnreadBytes?: number) {
  const websocket = createServerTransportWebSocket(
    maxUnreadBytes === undefined ? {} : { maxUnreadBytes },
  );
  const { hub } = memoryHub({ ports, transports: [websocket] });
  return { hub, websocket };
}

test("a data frame over 64 KiB closes the connection [wire.ws.closes#data-over][wire.ws.bytes.frame-max]", async () => {
  const { hub, websocket } = hubWith(memoryPorts());
  await using _ = hub;
  const { socket, closed } = await opened(websocket.endpoint);
  socket.send(
    encodeFrame({ type: "data", id: 1, bytes: new Uint8Array(65_536) }),
  );
  socket.send(
    encodeFrame({ type: "data", id: 1, bytes: new Uint8Array(65_537) }),
  );
  expect(await closed).toBe(1002);
});

test("put bytes a connection sends past `maxUnreadBytes`, the most of its puts the node holds that the store has not read, close it [wire.ws.closes#puts-unread][hub.shape.ws.unread]", async () => {
  const { hub, websocket } = hubWith(
    { ...memoryPorts(), blobs: stalled() },
    1024,
  );
  await using _ = hub;
  const runId = await start(hub);
  await acquire(hub, runId);
  const { socket, closed } = await opened(websocket.endpoint);
  const head = encoder.encode(JSON.stringify({ runId, size: 4096 }));
  socket.send(
    encodeFrame({
      type: "call",
      id: 1,
      operation: "blobs.put",
      mediaType: "application/json",
      token: EXECUTOR,
      body: head,
    }),
  );
  for (let piece = 0; piece < 4; piece += 1) {
    socket.send(
      encodeFrame({ type: "data", id: 1, bytes: new Uint8Array(600) }),
    );
  }
  expect(await closed).toBe(1008);
});

test("an answer's bytes are cancelled when its caller went before it was ready", async () => {
  const websocket = createServerTransportWebSocket();
  const asked = Promise.withResolvers<void>();
  const gone = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<string>();
  const bytes = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled.resolve("cancelled");
    },
  });
  await using _ = websocket.serve(async (_call, _presented, signal) => {
    signal.addEventListener("abort", () => {
      gone.resolve();
    });
    asked.resolve();
    await gone.promise;
    const body = encoder.encode("{}");
    return { status: 200, mediaType: "application/json", body, bytes };
  });
  const { endpoint } = websocket;
  const client = createClientTransportWebSocket({ endpoint, insecure: true });
  const leaving = new AbortController();
  const call = {
    operation: "blobs.get",
    mediaType: "application/json",
    body: encoder.encode("{}"),
  };
  const answered = client.call(call, EXECUTOR, leaving.signal);
  await asked.promise;
  leaving.abort();
  await expect(answered).rejects.toThrow();
  const late = Bun.sleep(1_000).then(() => "left open");
  expect(await Promise.race([cancelled.promise, late])).toBe("cancelled");
});
