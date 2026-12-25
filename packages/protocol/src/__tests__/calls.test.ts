import { expect, test } from "bun:test";
import { jsonCodec } from "../internal/codec/json.ts";
import { decodeFrame, encodeFrame } from "../internal/transport/frames.ts";
import { createRemotePorts } from "../internal/transport/remote.ts";
import type { Answer } from "../internal/transport/transport.ts";
import { createClientTransportWebSocket } from "../internal/transport/websocket.ts";

// What a client leaves behind of a call that fails on its own side.

const TOKEN = "token";
const head = { operation: "log-store.head", mediaType: "application/json" };

test("a call aborted while its WebSocket is dialed rejects at once and is never sent; the next call goes out on that connection", async () => {
  const upgrade = Promise.withResolvers<void>();
  const messages = Promise.withResolvers<void>();
  // Whose calls reached the node, by the token each carries.
  const reached: unknown[] = [];
  await using node = Bun.serve({
    port: 0,
    fetch: async (request, server) => {
      await upgrade.promise;
      server.upgrade(request);
    },
    websocket: {
      message: (_socket, data) => {
        const frame = decodeFrame(new Uint8Array(data as unknown as Buffer));
        if (frame.type === "call") reached.push(frame.token);
        messages.resolve();
      },
    },
  });
  const endpoint = `ws://127.0.0.1:${String(node.port)}`;
  await using client = createClientTransportWebSocket({ endpoint });
  const call = (token: string, signal: AbortSignal) =>
    client.call({ ...head, body: new Uint8Array() }, token, signal);
  const leaving = new AbortController();
  const left = call("leaving", leaving.signal);
  await Bun.sleep(10);
  leaving.abort();
  const late = Bun.sleep(500).then(() => "still waits");
  await expect(Promise.race([left, late])).rejects.toMatchObject({
    name: "AbortError",
  });
  upgrade.resolve();
  const staying = new AbortController();
  const stayed = call("staying", staying.signal);
  await messages.promise;
  expect(reached).toEqual(["staying"]);
  staying.abort();
  await expect(stayed).rejects.toMatchObject({ name: "AbortError" });
});

const text = new TextEncoder().encode("not json");
const unread: readonly [string, Answer][] = [
  [
    "in no codec of the client",
    { status: 200, mediaType: "text/x", body: text },
  ],
  [
    "whose head does not decode",
    { status: 200, mediaType: "application/json", body: text },
  ],
  ["of a call the node saw go away", { status: 499 }],
];

test.each(unread)(
  "an answer %s rejects, and its bytes are cancelled",
  async (_name, answer) => {
    let cancelled = 0;
    const bytes = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled += 1;
      },
    });
    await using remote = createRemotePorts({
      endpoint: "http://127.0.0.1:9",
      token: TOKEN,
      transport: {
        call: () => Promise.resolve({ ...answer, bytes }),
        [Symbol.asyncDispose]: () => Promise.resolve(),
      },
    });
    const blob = `sha256-${"0".repeat(64)}`;
    await expect(remote.blobs.get({ runId: "r", blob })).rejects.toThrow();
    expect(cancelled).toBe(1);
  },
);

test("an answer's bytes that are let go over a WebSocket are cancelled at the node, and what still arrives of them is dropped", async () => {
  const cancelled = Promise.withResolvers<number>();
  await using node = Bun.serve({
    port: 0,
    fetch: (request, server) => void server.upgrade(request),
    websocket: {
      message: (socket, data) => {
        const frame = decodeFrame(new Uint8Array(data as unknown as Buffer));
        const { type, id } = frame;
        const more = encodeFrame({ type: "data", id, bytes: text });
        if (type === "cancel") cancelled.resolve(id);
        if (type === "call") {
          const said = { status: 200, mediaType: "application/json" };
          const body = jsonCodec.encode({ size: 99 });
          socket.send(encodeFrame({ type: "answer", id, ...said, body }));
        }
        socket.send(more);
      },
    },
  });
  const endpoint = `ws://127.0.0.1:${String(node.port)}`;
  await using remote = createRemotePorts({ endpoint, token: TOKEN });
  const blob = `sha256-${"0".repeat(64)}`;
  const got = await remote.blobs.get({ runId: "r", blob });
  await got?.bytes.cancel();
  const late = Bun.sleep(500).then(() => "not cancelled");
  expect(await Promise.race([cancelled.promise, late])).toBe(1);
  // The connection still answers.
  expect((await remote.blobs.get({ runId: "r", blob }))?.size).toBe(99);
});
