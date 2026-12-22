// One WebSocket to a hub, held by a conversation: frames sent as a row
// writes them, or bytes and text that are no frame, and what the hub sent
// back, decoded, with the code it closed the connection by.

import {
  decodeFrame,
  encodeFrame,
  jsonCodec,
  type Frame,
} from "@corbits-experimental/core-protocol";

// A frame as a row writes it: a body as the JSON value it carries, and a
// data frame's bytes by their count, or as text.
export interface SentFrame {
  readonly type: "call" | "cancel" | "data";
  readonly id: number;
  readonly operation?: string;
  readonly mediaType?: string;
  readonly token?: string;
  readonly body?: unknown;
  readonly size?: number;
  readonly text?: string;
}

export interface Received {
  readonly frames: readonly unknown[];
  readonly closed?: number;
}

export interface Ws {
  send(frame: SentFrame | { readonly hex: string } | string): void;
  // Up to `count` frames, fewer only when the connection closed first.
  receive(count: number): Promise<Received>;
  close(): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function frameOf(sent: SentFrame): Frame {
  const { type, id } = sent;
  if (type === "cancel") return { type, id };
  if (type === "data") {
    const bytes =
      sent.text === undefined
        ? new Uint8Array(sent.size ?? 0)
        : encoder.encode(sent.text);
    return { type, id, bytes };
  }
  const { operation = "", token = "" } = sent;
  const mediaType = sent.mediaType ?? jsonCodec.mediaType;
  return {
    type,
    id,
    operation,
    mediaType,
    token,
    body: jsonCodec.encode(sent.body),
  };
}

// A frame as a row reads it: a JSON body as its value, bytes by their size
// and as text.
function shown(data: ArrayBuffer): unknown {
  const frame = decodeFrame(new Uint8Array(data));
  if (frame.type === "data") {
    const { type, id, bytes } = frame;
    return { type, id, size: bytes.length, text: decoder.decode(bytes) };
  }
  if (frame.type !== "answer") return frame;
  const { type, id, status, mediaType, body } = frame;
  const head = { type, id, status, mediaType };
  return body.length === 0
    ? head
    : { ...head, body: JSON.parse(decoder.decode(body)) as unknown };
}

export async function openSocket(endpoint: string): Promise<Ws> {
  const socket = new WebSocket(endpoint);
  socket.binaryType = "arraybuffer";
  const held: unknown[] = [];
  let closed: number | undefined;
  let wake: (() => void) | undefined;
  socket.addEventListener("message", ({ data }) => {
    held.push(shown(data as ArrayBuffer));
    wake?.();
  });
  socket.addEventListener("close", ({ code }) => {
    closed = code;
    wake?.();
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => {
      resolve();
    });
    socket.addEventListener("error", () => {
      reject(new Error(`no socket at ${endpoint}`));
    });
  });
  const receive = async (count: number): Promise<Received> => {
    if (held.length < count && closed === undefined) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      return receive(count);
    }
    const frames = held.splice(0, count);
    return closed === undefined ? { frames } : { frames, closed };
  };
  return {
    send: (frame) => {
      if (typeof frame === "string") socket.send(frame);
      else if ("hex" in frame) socket.send(Uint8Array.fromHex(frame.hex));
      else socket.send(encodeFrame(frameOf(frame)));
    },
    receive,
    close: () => {
      socket.close();
    },
  };
}
