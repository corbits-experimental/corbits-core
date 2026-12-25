import type { ServerWebSocket } from "bun";
import {
  isBearerToken,
  decodeFrame,
  encodeFrame,
  kindOf,
  MAX_BLOB_BYTES,
  sendBytes,
  type Frame,
  type FrameSocket,
  type Handle,
  type ServerTransport,
} from "@corbits-experimental/core-protocol";
import { MAX_WAIT_MS } from "./http.ts";
import { MAX_BODY_BYTES } from "./refusal.ts";

export interface ServerTransportWebSocketOptions {
  // 0 or absent: a port the system picks, which `endpoint` then names.
  readonly port?: number;
  readonly hostname?: string;
  // The server's certificate and key as PEM: the endpoint is then wss:.
  readonly tls?: { readonly cert: string; readonly key: string };
  // The most bytes of puts one connection may send ahead of the store
  // reading them: the hub's `maxBlobBytes`, `MAX_BLOB_BYTES` unless given.
  readonly maxUnreadBytes?: number;
}

export interface ServerTransportWebSocket extends ServerTransport {
  // The endpoint a client dials, once the hub serves the transport.
  readonly endpoint: string;
}

// The calls in flight on one connection, by id, so a cancel or a close
// abandons them; the bytes of each put still arriving; and who waits for
// the socket to drain. Nothing else is kept of a connection: no caller, no
// verdict, since every call presents its token and passes the door anew.
interface Connection {
  readonly calls: Map<number, AbortController>;
  readonly incoming: Map<number, ReadableStreamDefaultController<Uint8Array>>;
  readonly drains: Set<() => void>;
  readonly maxUnreadBytes: number;
}

// Each put's queue counts its bytes and wants none ahead of its reader, so
// how far a reader is behind is what its queue holds.
const UNREAD = new ByteLengthQueuingStrategy({ highWaterMark: 0 });

// A put's bytes as its data frames arrive, the empty one ending them.
function arriving(
  connection: Connection,
  id: number,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        connection.incoming.set(id, controller);
      },
    },
    UNREAD,
  );
}

// The bytes the connection's puts hold that their store has not read.
function unread(connection: Connection): number {
  let held = 0;
  for (const controller of connection.incoming.values()) {
    held += Math.max(0, -(controller.desiredSize ?? 0));
  }
  return held;
}

function received(
  socket: ServerWebSocket<Connection>,
  id: number,
  bytes: Uint8Array,
): void {
  const connection = socket.data;
  const controller = connection.incoming.get(id);
  if (controller === undefined) return;
  if (bytes.length === 0) {
    connection.incoming.delete(id);
    controller.close();
    return;
  }
  // A client sending faster than the store reads is bounded by the blob
  // maximum, not the hub's memory: there is no frame to slow it down.
  if (unread(connection) + bytes.length > connection.maxUnreadBytes) {
    socket.close(
      1008,
      `more than ${String(connection.maxUnreadBytes)} bytes of puts unread`,
    );
    return;
  }
  controller.enqueue(bytes);
}

// The socket as `sendBytes` sends on it: a drain the server reports, or
// the close, wakes whoever waits.
function frameSocket(socket: ServerWebSocket<Connection>): FrameSocket {
  return {
    send: (data) => socket.send(data),
    buffered: () => socket.getBufferedAmount(),
    drain: () =>
      new Promise((resolve) => {
        socket.data.drains.add(resolve);
      }),
  };
}

function drained(connection: Connection): void {
  const waiting = [...connection.drains];
  connection.drains.clear();
  for (const wake of waiting) wake();
}

function answer(
  socket: ServerWebSocket<Connection>,
  handle: Handle,
  data: Uint8Array,
): void {
  let frame;
  try {
    frame = decodeFrame(data);
  } catch (error) {
    // A peer that does not speak the frame format is not answered; a close
    // reason is at most 123 bytes.
    socket.close(1002, (error as Error).message.slice(0, 123));
    return;
  }
  const { calls, incoming } = socket.data;
  if (frame.type === "data") {
    received(socket, frame.id, frame.bytes);
    return;
  }
  if (frame.type === "cancel") {
    calls.get(frame.id)?.abort();
    incoming.get(frame.id)?.error(new Error("the call was cancelled"));
    incoming.delete(frame.id);
    return;
  }
  if (frame.type !== "call" || calls.has(frame.id)) return;
  called(socket, handle, frame);
}

// A call handed to the node; its answer, and any bytes after it, sent back
// under its id unless it was cancelled.
function called(
  socket: ServerWebSocket<Connection>,
  handle: Handle,
  frame: Extract<Frame, { type: "call" }>,
): void {
  const { calls, incoming } = socket.data;
  const { id, operation, mediaType, token, body } = frame;
  const abort = new AbortController();
  calls.set(id, abort);
  const presented = isBearerToken(token) ? { token } : {};
  const bytes =
    kindOf(operation) === "bytes-in" ? arriving(socket.data, id) : undefined;
  const call = { operation, mediaType, body, ...(bytes ? { bytes } : {}) };
  void handle(call, presented, abort.signal).then(async (answered) => {
    // Bytes the operation never read, a refused put's, are dropped as
    // they arrive.
    incoming.delete(id);
    if (abort.signal.aborted) {
      calls.delete(id);
      await answered.bytes?.cancel().catch(() => {});
      return;
    }
    socket.send(
      encodeFrame({
        type: "answer",
        id,
        status: answered.status,
        mediaType: answered.mediaType ?? "",
        body: answered.body ?? new Uint8Array(),
      }),
    );
    try {
      if (answered.bytes !== undefined) {
        await sendBytes(frameSocket(socket), id, answered.bytes, abort.signal);
      }
    } catch {
      // Cancelled or closed while the bytes streamed: nobody reads the rest.
    } finally {
      calls.delete(id);
    }
  });
}

// A server of its own for the transport, each binary message one frame.
function served(options: ServerTransportWebSocketOptions, handle: Handle) {
  return Bun.serve<Connection>({
    port: options.port ?? 0,
    hostname: options.hostname ?? "localhost",
    ...(options.tls === undefined ? {} : { tls: options.tls }),
    fetch: (request, bun) =>
      bun.upgrade(request, {
        data: {
          calls: new Map(),
          incoming: new Map(),
          drains: new Set(),
          maxUnreadBytes: options.maxUnreadBytes ?? MAX_BLOB_BYTES,
        },
      })
        ? undefined
        : new Response("a WebSocket transport: upgrade to call", {
            status: 426,
          }),
    websocket: {
      // A frame holds a call's body or one piece of a blob's bytes.
      maxPayloadLength: MAX_BODY_BYTES + 0x1_0000,
      // Longer than any held call waits.
      idleTimeout: (MAX_WAIT_MS / 1000) * 2,
      perMessageDeflate: false,
      message: (socket, data) => {
        if (typeof data === "string") {
          socket.close(1002, "frames are binary");
          return;
        }
        answer(socket, handle, new Uint8Array(data));
      },
      drain: (socket) => {
        drained(socket.data);
      },
      close: (socket) => {
        for (const call of socket.data.calls.values()) call.abort();
        for (const bytes of socket.data.incoming.values()) {
          bytes.error(new Error("the connection closed"));
        }
        drained(socket.data);
      },
    },
  });
}

// The WebSocket transport's node half: each call handed
// to the hub's `handle` with the token its frame carries.
export function createServerTransportWebSocket(
  options: ServerTransportWebSocketOptions = {},
): ServerTransportWebSocket {
  let endpoint: string | undefined;
  return {
    get endpoint(): string {
      if (endpoint === undefined) {
        throw new Error(
          "the WebSocket transport is not served yet: give it to createHub's transports",
        );
      }
      return endpoint;
    },
    serve: (handle) => {
      const server = served(options, handle);
      const scheme = options.tls === undefined ? "ws" : "wss";
      endpoint = `${scheme}://${server.hostname ?? "localhost"}:${String(server.port)}`;
      return {
        [Symbol.asyncDispose]: async () => {
          endpoint = undefined;
          await server.stop(true);
        },
      };
    },
  };
}
