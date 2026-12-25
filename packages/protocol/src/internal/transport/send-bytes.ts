import { DATA_FRAME_BYTES, encodeFrame } from "./frames.ts";

// A socket data frames go out on: `buffered` is what it holds unsent, and
// `drain` resolves once it has sent some, or closed.
export interface FrameSocket {
  send(data: Uint8Array): unknown;
  buffered(): number;
  drain(): Promise<void>;
}

// `bytes` until `signal` aborts: reading then rejects at once, and the
// source is cancelled, though it may be long in giving its next bytes.
function until(
  signal: AbortSignal,
  bytes: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const reader = bytes.getReader();
  let out: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stop = (): void => {
    out?.error(signal.reason);
    reader.cancel(signal.reason).catch(() => {});
  };
  const unhook = (): void => signal.removeEventListener("abort", stop);
  const passed = new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        out = controller;
      },
      pull: async (controller) => {
        const { done, value } = await reader.read();
        if (signal.aborted) return;
        if (!done) return controller.enqueue(value);
        unhook();
        controller.close();
      },
      cancel: (reason) => {
        unhook();
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return passed;
}

// A call's bytes as data frames under its id, the last one empty. It sends
// the next frame only once the socket holds no more than a frame unsent,
// so a slow reader holds the sender back rather than growing its buffer
// by a whole blob.
export async function sendBytes(
  socket: FrameSocket,
  id: number,
  bytes: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<void> {
  for await (const value of signal ? until(signal, bytes) : bytes) {
    await sendFrom(socket, id, value, 0, signal);
  }
  socket.send(encodeFrame({ type: "data", id, bytes: new Uint8Array() }));
}

// `value` from `at` as data frames, each once the socket has room for it.
async function sendFrom(
  socket: FrameSocket,
  id: number,
  value: Uint8Array,
  at: number,
  signal?: AbortSignal,
): Promise<void> {
  if (at >= value.length) return;
  await room(socket, signal);
  const piece = value.subarray(at, at + DATA_FRAME_BYTES);
  socket.send(encodeFrame({ type: "data", id, bytes: piece }));
  await sendFrom(socket, id, value, at + DATA_FRAME_BYTES, signal);
}

// Resolves once `socket` holds no more than a frame unsent.
async function room(socket: FrameSocket, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (socket.buffered() <= DATA_FRAME_BYTES) return;
  await socket.drain();
  await room(socket, signal);
}
