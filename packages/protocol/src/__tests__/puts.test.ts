import { expect, test } from "bun:test";
import { decodeFrame, encodeFrame } from "../internal/transport/frames.ts";
import { createRemotePorts } from "../internal/transport/remote.ts";
import { sendBytes } from "../internal/transport/send-bytes.ts";

// A put over a WebSocket whose source gives bytes slowly, or no more.

const piece = new Uint8Array(8);

// A source that gives one piece and then nothing, and whether it was let go.
function quiet(): {
  bytes: ReadableStream<Uint8Array>;
  isCancelled: () => boolean;
} {
  let cancelled = false;
  const bytes = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(piece);
    },
    cancel: () => {
      cancelled = true;
    },
  });
  return { bytes, isCancelled: () => cancelled };
}

const late = () => Bun.sleep(500).then(() => "still sends");

test.each([
  ["whose connection closes", "closed: code 1001", true],
  ["that is aborted", "aborted", false],
])(
  "a put %s while its source is quiet rejects at once and lets the source go",
  async (_name, message, doesClose) => {
    const leaving = new AbortController();
    await using node = Bun.serve({
      port: 0,
      fetch: (request, server) => void server.upgrade(request),
      websocket: {
        message: (socket, data) => {
          const frame = decodeFrame(new Uint8Array(data as unknown as Buffer));
          if (frame.type !== "data") return;
          if (doesClose) socket.close(1001, "bye");
          else leaving.abort();
        },
      },
    });
    const endpoint = `ws://127.0.0.1:${String(node.port)}`;
    await using remote = createRemotePorts({ endpoint, token: "token" });
    const { bytes, isCancelled } = quiet();
    const put = remote.blobs.put({ runId: "r", bytes }, leaving.signal);
    await expect(Promise.race([put, late()])).rejects.toThrow(message);
    await Bun.sleep(10);
    expect(isCancelled()).toBe(true);
  },
);

test("a put answered before its bytes have ended sends the rest of them, and the empty frame that ends them", async () => {
  const lengths: number[] = [];
  await using node = Bun.serve({
    port: 0,
    fetch: (request, server) => void server.upgrade(request),
    websocket: {
      message: (socket, data) => {
        const frame = decodeFrame(new Uint8Array(data as unknown as Buffer));
        if (frame.type === "data") lengths.push(frame.bytes.length);
        if (frame.type !== "call") return;
        const { id } = frame;
        const said = { status: 413, mediaType: "", body: new Uint8Array() };
        socket.send(encodeFrame({ type: "answer", id, ...said }));
      },
    },
  });
  const endpoint = `ws://127.0.0.1:${String(node.port)}`;
  await using remote = createRemotePorts({ endpoint, token: "token" });
  let given = 0;
  const bytes = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      await Bun.sleep(10);
      given += 1;
      controller.enqueue(piece);
      if (given === 3) controller.close();
    },
  });
  await expect(remote.blobs.put({ runId: "r", bytes })).rejects.toMatchObject({
    status: 413,
  });
  await Bun.sleep(20);
  expect(lengths).toEqual([8, 8, 8, 0]);
});

test("sendBytes aborted while its source is quiet rejects at once, sends no frame more and lets the source go", async () => {
  const sent: number[] = [];
  const socket = {
    send: (data: Uint8Array) => sent.push(data.length),
    buffered: () => 0,
    drain: () => Promise.resolve(),
  };
  const { bytes, isCancelled } = quiet();
  const abort = new AbortController();
  const sending = sendBytes(socket, 1, bytes, abort.signal);
  await Bun.sleep(10);
  abort.abort(new Error("gone"));
  await expect(Promise.race([sending, late()])).rejects.toThrow("gone");
  expect(sent).toEqual([13]);
  expect(isCancelled()).toBe(true);
});
