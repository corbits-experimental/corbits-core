// The WebSocket transport's one frame format, each frame
// one binary message: a type byte, the call's id (u32, big-endian) that
// pairs an answer with its call, and the type's fields, strings as a
// length then ASCII, the body as the rest of the message. The body is the
// codec's bytes, which no codec could carry inside itself.
//
//   call    0x01 id  op-length:u8 op  type-length:u8 type  token-length:u16 token  body
//   answer  0x02 id  status:u16  type-length:u8 type  body
//   cancel  0x03 id
//   data    0x04 id  bytes
//
// A call of a `bytes-in` operation, and an answer of 2xx to a `bytes-out`
// one, is followed by data frames under its id carrying the blob's bytes in
// order, the last of them empty; the call's or answer's body is then its
// head. Each data frame is one piece of the bytes as they stream, so
// neither end holds a whole blob.
//
// Vectors: conformance/transport/frames.jsonl.

export type Frame =
  | {
      readonly type: "call";
      readonly id: number;
      readonly operation: string;
      readonly mediaType: string;
      readonly token: string;
      readonly body: Uint8Array;
    }
  | {
      readonly type: "answer";
      readonly id: number;
      readonly status: number;
      // Empty for an answer with no body.
      readonly mediaType: string;
      readonly body: Uint8Array;
    }
  | { readonly type: "cancel"; readonly id: number }
  | { readonly type: "data"; readonly id: number; readonly bytes: Uint8Array };

// The most bytes one data frame carries, so a reader whose heap is small
// takes a whole blob a frame at a time, never a frame larger than this.
export const DATA_FRAME_BYTES = 65_536;

const ASCII = /^[\u0020-\u007E]*$/u;
const TYPES = { call: 1, answer: 2, cancel: 3, data: 4 } as const;

function ascii(text: string, max: number, what: string): Uint8Array {
  if (!ASCII.test(text) || text.length > max) {
    throw new Error(
      `a frame's ${what} is printable ASCII of at most ${String(max)} characters`,
    );
  }
  return Uint8Array.from(text, (char) => char.codePointAt(0) ?? 0);
}

function counted(text: string, width: 1 | 2, what: string): Uint8Array {
  const bytes = ascii(text, width === 1 ? 0xff : 0xffff, what);
  const head =
    width === 1 ? [bytes.length] : [bytes.length >> 8, bytes.length & 0xff];
  return Uint8Array.from([...head, ...bytes]);
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function encodeFrame(frame: Frame): Uint8Array {
  const head = new Uint8Array(5);
  head[0] = TYPES[frame.type];
  new DataView(head.buffer).setUint32(1, frame.id);
  if (frame.type === "cancel") return head;
  if (frame.type === "data") return joined([head, frame.bytes]);
  if (frame.type === "call") {
    return joined([
      head,
      counted(frame.operation, 1, "operation"),
      counted(frame.mediaType, 1, "media type"),
      counted(frame.token, 2, "token"),
      frame.body,
    ]);
  }
  const status = Uint8Array.of(frame.status >> 8, frame.status & 0xff);
  return joined([
    head,
    status,
    counted(frame.mediaType, 1, "media type"),
    frame.body,
  ]);
}

class FrameReader {
  at = 5;
  constructor(readonly bytes: Uint8Array) {}

  number(width: 1 | 2): number {
    if (this.at + width > this.bytes.length) throw malformed("it ends early");
    const [a = 0, b = 0] = this.bytes.subarray(this.at, this.at + width);
    this.at += width;
    return width === 1 ? a : (a << 8) | b;
  }

  text(width: 1 | 2): string {
    const n = this.number(width);
    if (this.at + n > this.bytes.length) throw malformed("it ends early");
    const text = String.fromCodePoint(
      ...this.bytes.subarray(this.at, this.at + n),
    );
    this.at += n;
    if (!ASCII.test(text)) throw malformed("a string is not printable ASCII");
    return text;
  }

  rest(): Uint8Array {
    return this.bytes.slice(this.at);
  }
}

const malformed = (why: string): Error =>
  new Error(`not a frame of the WebSocket transport: ${why}`);

// The frame `bytes` hold; throws for anything else.
export function decodeFrame(bytes: Uint8Array): Frame {
  if (bytes.length < 5) throw malformed("it is shorter than its head");
  const id = new DataView(bytes.buffer, bytes.byteOffset, 5).getUint32(1);
  const read = new FrameReader(bytes);
  switch (bytes[0]) {
    case TYPES.call: {
      const operation = read.text(1);
      const mediaType = read.text(1);
      const token = read.text(2);
      return {
        type: "call",
        id,
        operation,
        mediaType,
        token,
        body: read.rest(),
      };
    }
    case TYPES.answer: {
      const status = read.number(2);
      const mediaType = read.text(1);
      return { type: "answer", id, status, mediaType, body: read.rest() };
    }
    case TYPES.cancel:
      if (bytes.length !== 5)
        throw malformed("a cancel carries nothing after its id");
      return { type: "cancel", id };
    case TYPES.data:
      if (bytes.length - 5 > DATA_FRAME_BYTES) {
        throw malformed(
          `a data frame carries at most ${String(DATA_FRAME_BYTES)} bytes`,
        );
      }
      return { type: "data", id, bytes: read.rest() };
    default:
      throw malformed(`type ${String(bytes[0])} is none of 1, 2, 3, 4`);
  }
}
