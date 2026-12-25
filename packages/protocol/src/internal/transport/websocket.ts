import { abortable } from "../ports/abort.ts";
import { kindOf } from "../ports/operations.ts";
import { dial, type Held } from "./dial.ts";
import { parseEndpoint } from "./endpoint.ts";
import { DATA_FRAME_BYTES, decodeFrame, encodeFrame } from "./frames.ts";
import { checkedEndpoint } from "./http.ts";
import type {
  Answer,
  Call,
  ClientTransport,
  TransportOptions,
} from "./transport.ts";

interface Pending {
  // The answer is followed by data frames: a `bytes-out` operation's.
  readonly bytesOut: boolean;
  resolve(answer: Answer): void;
  reject(error: Error): void;
}

// The bytes of an answer as its data frames arrive.
type Incoming = ReadableStreamDefaultController<Uint8Array>;

function abortError(): Error {
  return new DOMException("the call was aborted", "AbortError");
}

// A socket data frames go out on: `buffered` is what it holds unsent, and
// `drain` resolves once it has sent some, or closed.
export interface FrameSocket {
  send(data: Uint8Array): unknown;
  buffered(): number;
  drain(): Promise<void>;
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
  for await (const value of bytes) {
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

// How long a client socket, which tells no drain, is left to send before
// its buffer is read again.
const DRAIN_POLL_MS = 2;

// A client socket as a `FrameSocket`. A socket that closed holds what it
// held for good, so its drain rejects: nobody reads the rest.
function frameSocket(socket: WebSocket): FrameSocket {
  return {
    send: (data) => {
      socket.send(data);
    },
    buffered: () => socket.bufferedAmount,
    drain: () =>
      socket.readyState === WebSocket.OPEN
        ? new Promise((resolve) => {
            setTimeout(resolve, DRAIN_POLL_MS);
          })
        : Promise.reject(new Error("the connection closed")),
  };
}

// Passes bytes through and calls `done` once they end, however they end.
function ending(done: () => void): TransformStream<Uint8Array, Uint8Array> {
  return new TransformStream({
    flush: done,
    cancel: done,
  } as Transformer<Uint8Array, Uint8Array>);
}

// Tells the node a call is given up, while there is a connection to say so.
function cancel(socket: WebSocket, id: number): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(encodeFrame({ type: "cancel", id }));
}

// One connection, opened at the first call and again at the first call
// after it closed: the node keeps nothing of a connection, so a call made
// after a reconnect, to this node process or another, is judged as any
// other. A call in flight when the connection closes rejects, as a request
// whose connection broke does.
class ClientTransportWebSocket implements ClientTransport {
  private readonly pending = new Map<number, Pending>();
  private readonly incoming = new Map<number, Incoming>();
  private next = 0;
  private open: Promise<WebSocket> | undefined;

  constructor(
    private readonly endpoint: string,
    private readonly held: Held,
  ) {}

  async call(call: Call, token: string, signal?: AbortSignal): Promise<Answer> {
    // The connection is every call's: one that goes away leaves it to open.
    const socket = await abortable(signal, () => this.live());
    if (signal?.aborted) throw abortError();
    this.next = (this.next + 1) % 0x1_0000_0000;
    const id = this.next;
    const bytesOut = kindOf(call.operation) === "bytes-out";
    const answered = new Promise<Answer>((resolve, reject) => {
      this.pending.set(id, { bytesOut, resolve, reject });
    });
    const onAbort = (): void => {
      const waiting = this.pending.get(id);
      const streaming = this.incoming.get(id);
      if (waiting === undefined && streaming === undefined) return;
      this.pending.delete(id);
      this.incoming.delete(id);
      cancel(socket, id);
      waiting?.reject(abortError());
      streaming?.error(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const { operation, mediaType, body, bytes } = call;
    socket.send(
      encodeFrame({ type: "call", id, token, operation, mediaType, body }),
    );
    try {
      if (bytes !== undefined) {
        await sendBytes(frameSocket(socket), id, bytes, signal);
      }
      const answer = await answered;
      if (answer.bytes !== undefined) {
        // The abort listener stays while the bytes stream, and goes with
        // them.
        const unhook = (): void => {
          signal?.removeEventListener("abort", onAbort);
        };
        return { ...answer, bytes: answer.bytes.pipeThrough(ending(unhook)) };
      }
      signal?.removeEventListener("abort", onAbort);
      return answer;
    } catch (error) {
      signal?.removeEventListener("abort", onAbort);
      this.abandon(socket, id);
      throw error;
    }
  }

  // A call that failed before its answer, its bytes' own error say: the
  // node abandons it, and a put keeps nothing.
  private abandon(socket: WebSocket, id: number): void {
    if (this.pending.delete(id)) cancel(socket, id);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    const socket = await this.open?.catch(() => null);
    socket?.close();
  }

  // The socket, open. One the node has begun to close would take a call and
  // lose it, so its end is waited for and the call goes out on the next.
  private async live(): Promise<WebSocket> {
    const socket = await this.socket();
    if (socket.readyState === WebSocket.OPEN) return socket;
    if (this.open !== undefined) {
      await new Promise((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
      });
    }
    return this.live();
  }

  private socket(): Promise<WebSocket> {
    this.open ??= dial(this.endpoint, this.held).then(
      (socket) => {
        socket.addEventListener("message", ({ data }) => {
          this.answer(socket, new Uint8Array(data as ArrayBuffer));
        });
        socket.addEventListener("close", ({ code }) => {
          this.closed(`code ${String(code)}`);
        });
        return socket;
      },
      (error: unknown) => {
        this.open = undefined;
        throw error;
      },
    );
    return this.open;
  }

  private answer(socket: WebSocket, data: Uint8Array): void {
    const frame = decodeFrame(data);
    if (frame.type === "data") {
      const streaming = this.incoming.get(frame.id);
      if (streaming === undefined) return;
      if (frame.bytes.length > 0) {
        streaming.enqueue(frame.bytes);
        return;
      }
      this.incoming.delete(frame.id);
      streaming.close();
      return;
    }
    const waiting = this.pending.get(frame.id);
    if (frame.type !== "answer" || waiting === undefined) return;
    this.pending.delete(frame.id);
    const ok = frame.status >= 200 && frame.status < 300;
    const bytes =
      waiting.bytesOut && ok ? this.arriving(socket, frame.id) : undefined;
    waiting.resolve({
      status: frame.status,
      ...(frame.body.length === 0
        ? {}
        : { mediaType: frame.mediaType, body: frame.body }),
      ...(bytes === undefined ? {} : { bytes }),
    });
  }

  // An answer's bytes as their data frames arrive.
  private arriving(socket: WebSocket, id: number): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.incoming.set(id, controller);
      },
      // Its reader let the rest go, so the node need not send it.
      cancel: () => {
        if (this.incoming.delete(id)) cancel(socket, id);
      },
    });
  }

  private closed(why: string): void {
    this.open = undefined;
    const lost = (): Error =>
      new Error(`the connection to ${this.endpoint} closed: ${why}`);
    for (const waiting of this.pending.values()) waiting.reject(lost());
    this.pending.clear();
    for (const streaming of this.incoming.values()) streaming.error(lost());
    this.incoming.clear();
  }
}

// The WebSocket transport's client, for a ws: or wss:
// endpoint the transport rule admits.
export function createClientTransportWebSocket(
  options: Omit<TransportOptions, "fetch">,
): ClientTransport {
  const endpoint = checkedEndpoint(options);
  const { scheme } = parseEndpoint(endpoint) ?? { scheme: "" };
  if (scheme !== "ws" && scheme !== "wss") {
    throw new Error(
      `the WebSocket transport dials ws: and wss:, and the endpoint is ${scheme}:`,
    );
  }
  const { ca, pin } = options;
  return new ClientTransportWebSocket(endpoint, {
    ...(ca === undefined ? {} : { ca }),
    ...(pin === undefined ? {} : { pin }),
  });
}
