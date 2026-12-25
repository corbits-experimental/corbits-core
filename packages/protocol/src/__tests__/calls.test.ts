import { expect, test } from "bun:test";
import { decodeFrame } from "../internal/transport/frames.ts";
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
