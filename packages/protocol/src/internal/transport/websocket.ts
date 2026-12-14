import { kindOf } from "../ports/operations.ts";
import { parseEndpoint } from "./endpoint.ts";
import { DATA_FRAME_BYTES, decodeFrame, encodeFrame } from "./frames.ts";
import { checkedEndpoint, pinCheck, type Tls } from "./http.ts";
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
interface Incoming {
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
}

type Held = Pick<TransportOptions, "ca" | "pin">;

function abortError(): Error {
  return new DOMException("the call was aborted", "AbortError");
}

// A socket dialed to `endpoint`, its TLS held to `ca` and `pin` at every
// connection, a reconnect's too, and open.
async function dial(endpoint: string, { ca, pin }: Held): Promise<WebSocket> {
  const check = pin === undefined ? undefined : await pinCheck(pin);
  const tls: Tls = {
    ...(ca === undefined ? {} : { ca }),
    ...(check === undefined ? {} : { checkServerIdentity: check }),
  };
  const options: Bun.WebSocketOptions = {
    ...(ca === undefined && check === undefined ? {} : { tls }),
    perMessageDeflate: false,
  };
  const socket = new WebSocket(endpoint, options);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => {
      resolve();
    });
    socket.addEventListener("error", () => {
      reject(new Error(`no connection to ${endpoint}`));
    });
  });
  return socket;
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
    if (signal?.aborted) throw abortError();
    const socket = await this.socket();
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
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(encodeFrame({ type: "cancel", id }));
      }
      waiting?.reject(abortError());
      streaming?.controller.error(abortError());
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
    if (this.pending.delete(id) && socket.readyState === WebSocket.OPEN) {
      socket.send(encodeFrame({ type: "cancel", id }));
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    const socket = await this.open?.catch(() => null);
    socket?.close();
  }

  private socket(): Promise<WebSocket> {
    this.open ??= dial(this.endpoint, this.held).then(
      (socket) => {
        socket.addEventListener("message", ({ data }) => {
          this.answer(new Uint8Array(data as ArrayBuffer));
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

  private answer(data: Uint8Array): void {
    const frame = decodeFrame(data);
    if (frame.type === "data") {
      const streaming = this.incoming.get(frame.id);
      if (streaming === undefined) return;
      if (frame.bytes.length > 0) {
        streaming.controller.enqueue(frame.bytes);
        return;
      }
      this.incoming.delete(frame.id);
      streaming.controller.close();
      return;
    }
    const waiting = this.pending.get(frame.id);
    if (frame.type !== "answer" || waiting === undefined) return;
    this.pending.delete(frame.id);
    const ok = frame.status >= 200 && frame.status < 300;
    const bytes =
      waiting.bytesOut && ok
        ? new ReadableStream<Uint8Array>({
            start: (controller) => {
              this.incoming.set(frame.id, { controller });
            },
          })
        : undefined;
    waiting.resolve({
      status: frame.status,
      ...(frame.body.length === 0
        ? {}
        : { mediaType: frame.mediaType, body: frame.body }),
      ...(bytes === undefined ? {} : { bytes }),
    });
  }

  private closed(why: string): void {
    this.open = undefined;
    for (const waiting of this.pending.values()) {
      waiting.reject(
        new Error(`the connection to ${this.endpoint} closed: ${why}`),
      );
    }
    this.pending.clear();
    for (const streaming of this.incoming.values()) {
      streaming.controller.error(
        new Error(`the connection to ${this.endpoint} closed: ${why}`),
      );
    }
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
