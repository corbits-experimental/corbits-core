// The HTTP transport on a hub (rules `wire.http.*`): what its `fetch` hands to
// `handle` and answers from it, a body refused unread, a put read as it
// streams, the headers of an answer with bytes, a client's next call after
// its connection closed, and a blob read a range at a time.

import { expect, test } from "bun:test";
import { createServerTransportWebSocket } from "@corbits-experimental/core-hub";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  bytes,
  createBlobsMemory,
  createClientTransportHttp,
  createClientTransportWebSocket,
  createRemotePorts,
  endpointRefusal,
  HEAD_LENGTH,
  jsonCodec,
  type Blobs,
  type Presented,
} from "@corbits-experimental/core-protocol";
import {
  acquire,
  BASE,
  EXECUTOR,
  live,
  memoryHub,
  memoryPorts,
  OPERATOR,
  request,
  start,
} from "./index.ts";

const png = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
const MEBIBYTE = 1024 * 1024;

test("a call POSTed to the hub's `fetch` is handed to `hub.handle`, and the answer is the response's status, its `Content-Type` and its body: a value, a refusal and an answer with no body are each read by the HTTP client as `handle` answered the same call, and a transport given to `transports` hands its calls to the same entry [hub.shape.transports][wire.http.answer]", async () => {
  const websocket = createServerTransportWebSocket();
  const { hub } = memoryHub({ transports: [websocket] });
  await using _ = hub;
  const runId = await start(hub);
  await acquire(hub, runId);
  const { endpoint, fetch } = hub.connect(EXECUTOR);
  await using http = createClientTransportHttp({ endpoint, fetch });
  const socket = { endpoint: websocket.endpoint };
  await using ws = createClientTransportWebSocket(socket);
  const { mediaType } = jsonCodec;
  const calling = (operation: string, value: unknown) => ({
    operation,
    mediaType,
    body: jsonCodec.encode(value),
  });
  const first = calling("log-store.head", { runId });
  const calls = [
    first,
    calling("log-store.head", {}),
    calling("inbox.ack", { runId, inputIds: [] }),
  ];
  const statuses = await Promise.all(
    calls.map(async (call) => {
      const handed = await hub.handle(call, { token: EXECUTOR }, live());
      expect(await http.call(call, EXECUTOR, live())).toEqual(handed);
      expect(await ws.call(call, EXECUTOR, live())).toEqual(handed);
      return handed.status;
    }),
  );
  expect(statuses).toEqual([200, 400, 204]);
  const path = "/ports/log-store/head";
  const response = await hub.fetch(request("POST", path, { runId }, EXECUTOR));
  const handed = await hub.handle(first, { token: EXECUTOR }, live());
  expect(response.status).toBe(handed.status);
  expect(response.headers.get("content-type")).toBe(mediaType);
  const body: unknown = new Uint8Array(await response.arrayBuffer());
  expect(body).toEqual(handed.body);
});

test("a request whose `Content-Length` is over the node's limit, 64 MiB, is answered 413 `too large` before any of its body is read, on a path of the binding and on an operator's; one stating the limit is read [wire.http.too-large]", async () => {
  const { hub } = memoryHub();
  const stating = async (path: string, length: number) => {
    let read = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          read = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = {
      authorization: `Bearer ${OPERATOR}`,
      "content-type": "application/json",
      "content-length": String(length),
    };
    const init = { method: "POST", headers, body, duplex: "half" };
    const sent = new Request(`${BASE}${path}`, init as RequestInit);
    const response = await hub.fetch(sent);
    return [response.status, read];
  };
  const over = 64 * MEBIBYTE + 1;
  expect(await stating("/ports/log-store/append", over)).toEqual([413, false]);
  expect(await stating("/runs", over)).toEqual([413, false]);
  expect(await stating("/runs", over - 1)).toEqual([400, true]);
  const refused = await hub.fetch(
    new Request(`${BASE}/ports/log-store/append`, {
      method: "POST",
      headers: { "content-length": String(over) },
    }),
  );
  expect(await refused.json()).toMatchObject({ error: "too large" });
});

test("a bytes call's request streams, so neither side holds a blob whole: over a socket, the node's store has read the first bytes of a put before the client sends the rest [wire.http.bytes.streams]", async () => {
  const store = createBlobsMemory();
  const { promise: reached, resolve } = Promise.withResolvers<void>();
  const seen = (): TransformStream<Uint8Array, Uint8Array> =>
    new TransformStream({
      transform: (chunk, controller) => {
        resolve();
        controller.enqueue(chunk);
      },
    });
  const blobs: Blobs = {
    ...store,
    put: (req, signal) =>
      store.put({ ...req, bytes: req.bytes.pipeThrough(seen()) }, signal),
  };
  const { hub } = memoryHub({ ports: { ...memoryPorts(), blobs } });
  await using _ = hub;
  const server = Bun.serve({ port: 0, fetch: (req) => hub.fetch(req) });
  const runId = await start(hub);
  await acquire(hub, runId);
  const endpoint = server.url.origin;
  await using remote = createRemotePorts({ endpoint, token: EXECUTOR });
  const sent = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(png.slice(0, 400));
    },
    pull: async (controller) => {
      await reached;
      controller.enqueue(png.slice(400));
      controller.close();
    },
  });
  const put = await remote.blobs.put({ runId, size: 1000, bytes: sent });
  expect(put.size).toBe(1000);
  await server.stop(true);
});

test("an answer with bytes, a `blobs.get`'s, carries `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, its body its head in the codec then the raw bytes [wire.http.bytes.headers]", async () => {
  const { hub } = memoryHub();
  await using _ = hub;
  const runId = await start(hub);
  await acquire(hub, runId);
  await using remote = createRemotePorts(hub.connect(EXECUTOR));
  const sent = new Blob([png]).stream();
  const { blob } = await remote.blobs.put({ runId, size: 1000, bytes: sent });
  const get = { runId, blob };
  const response = await hub.fetch(
    request("POST", "/ports/blobs/get", get, EXECUTOR),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const head = Number(response.headers.get(HEAD_LENGTH));
  const body = new Uint8Array(await response.arrayBuffer());
  expect(jsonCodec.decode(body.subarray(0, head))).toEqual({ size: 1000 });
  expect(body.subarray(head)).toEqual(png);
});

test("a client whose connection the node closed reconnects and calls again: its next call is answered on a new connection [wire.http.connection.reconnects]", async () => {
  const { hub } = memoryHub();
  await using _ = hub;
  const runId = await start(hub);
  const serve = (port: number) =>
    Bun.serve({ port, fetch: (req) => hub.fetch(req) });
  const first = serve(0);
  const endpoint = first.url.origin;
  await using remote = createRemotePorts({ endpoint, token: EXECUTOR });
  expect(await remote.logStore.head({ runId })).toBe(1);
  // Every connection the node kept is closed.
  await first.stop(true);
  const second = serve(Number(new URL(endpoint).port));
  expect(await remote.logStore.head({ runId })).toBe(1);
  await second.stop(true);
});

const REVOCABLE = "revocable-token-0123456789";

test("a blob is read by range, the range asked for the window answered, and each range passes the door as any call does: an executor's token is refused 403, and a credential withdrawn between two ranges 401 at the next [wire.http.range]", async () => {
  let revoked = false;
  const authenticate = ({ token }: Presented) =>
    !revoked && token === REVOCABLE ? { id: "revocable" } : undefined;
  const { hub } = memoryHub({ authenticate });
  await using _ = hub;
  const client = createHubClient(hub.connect(OPERATOR));
  const input = { image: bytes(png, "image/png") };
  const runId = await client.start("p", { input });
  const [started] = await client.events(runId, { stored: true });
  const blob = started?.blobs?.find((entry) => entry.mediaType)?.blob ?? "";
  const ranged = (offset: number, token = REVOCABLE) =>
    hub.fetch(
      request(
        "GET",
        `/runs/${runId}/blobs/${blob}?offset=${String(offset)}&length=300`,
        undefined,
        token,
      ),
    );
  const offsets = [0, 300, 900];
  const windows = await Promise.all(
    offsets.map(async (offset) => {
      const answer = await ranged(offset);
      return new Uint8Array(await answer.arrayBuffer());
    }),
  );
  expect(windows).toEqual(offsets.map((at) => png.slice(at, at + 300)));
  expect((await ranged(300, EXECUTOR)).status).toBe(403);
  revoked = true;
  expect((await ranged(300)).status).toBe(401);
});

test("in-process is loopback: the endpoint `hub.connect` gives, plain `http`, is one a client may send its credential to without `insecure`, and a call made with it is answered [wire.endpoint.loopback.in-process]", async () => {
  const { hub } = memoryHub();
  await using _ = hub;
  const reach = hub.connect(EXECUTOR);
  expect(reach.endpoint).toStartWith("http://");
  expect(endpointRefusal(reach.endpoint)).toBeUndefined();
  expect(endpointRefusal("http://hub.example")?.reason).toBe("not-loopback");
  await using remote = createRemotePorts(reach);
  expect(await remote.work.identity()).toMatchObject({ serves: ["*"] });
});
