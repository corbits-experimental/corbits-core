import { expect, test } from "bun:test";
import { createRemotePorts } from "../internal/transport/remote.ts";
import { createClientTransportWebSocket } from "../internal/transport/websocket.ts";

// A put over a WebSocket that ends before any of its bytes are sent.

type Upgrade = (request: Request, server: Bun.Server<undefined>) => unknown;
const hangs: Upgrade = () => new Promise<never>(() => {});
const refuses: Upgrade = () => new Response(null, { status: 503 });

const opens: Upgrade = (request, server) => void server.upgrade(request);

const ABORTED = { name: "AbortError", message: "the call was aborted" };

test.each([
  ["aborted while its connection is dialed", hangs, 10, "token", ABORTED],
  ["aborted beforehand", hangs, 0, "token", ABORTED],
  [
    "whose connection cannot be dialed",
    refuses,
    undefined,
    "token",
    { message: expect.stringContaining("no connection to ws://") as string },
  ],
  [
    "whose token no frame can carry",
    opens,
    undefined,
    "tök",
    { message: expect.stringContaining("ASCII") as string },
  ],
] as const)(
  "a put %s rejects and lets its source go, once",
  async (_name, upgrade, abortAfter, token, error) => {
    await using node = Bun.serve({
      port: 0,
      fetch: (request, server) => upgrade(request, server) as Response,
      websocket: { message: () => {} },
    });
    const client = createClientTransportWebSocket({
      endpoint: `ws://127.0.0.1:${String(node.port)}`,
    });
    let cancels = 0;
    const bytes = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancels += 1;
      },
    });
    const leaving = new AbortController();
    if (abortAfter === 0) leaving.abort();
    const put = client.call(
      {
        operation: "blobs.put",
        mediaType: "application/json",
        body: new Uint8Array(),
        bytes,
      },
      token,
      leaving.signal,
    );
    if (abortAfter) setTimeout(() => leaving.abort(), abortAfter);
    const late = Bun.sleep(500).then(() => "still waits");
    await expect(Promise.race([put, late])).rejects.toMatchObject(error);
    await Bun.sleep(10);
    expect(cancels).toBe(1);
  },
);

test.each(["http", "ws"])(
  "a put through the ports over %s, aborted beforehand, lets its source go",
  async (scheme) => {
    await using ports = createRemotePorts({
      endpoint: `${scheme}://127.0.0.1:9`,
      token: "token",
    });
    let cancels = 0;
    const bytes = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancels += 1;
      },
    });
    const put = ports.blobs.put({ runId: "r", bytes }, AbortSignal.abort());
    await expect(put).rejects.toMatchObject({ name: "AbortError" });
    expect(cancels).toBe(1);
  },
);
