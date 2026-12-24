import type { Json, JsonObject } from "./row.ts";

// Bytes as a conversation writes them: `{ "hex" }`,
// `{ "utf8" }`, `{ "base64" }`, or `{ "fill": n, "offset"?: o }`, n bytes
// of a fixed sequence whose byte i is i mod 251 (a period that divides no
// power of two, so ranges of a large fill read at different offsets
// differ). A testee always answers `{ "base64" }`.

const FILL_PERIOD = 251;

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const only = (value: JsonObject, ...keys: string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

export function isBytes(value: unknown): value is JsonObject {
  if (!isObject(value)) return false;
  const one = (key: string, type: string): boolean =>
    typeof value[key] === type && only(value, key);
  return (
    one("hex", "string") ||
    one("utf8", "string") ||
    one("base64", "string") ||
    (typeof value["fill"] === "number" && only(value, "fill", "offset"))
  );
}

export function fill(length: number, offset = 0): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => (offset + i) % FILL_PERIOD);
}

export function decode(value: Json): Uint8Array {
  if (!isBytes(value)) {
    throw new TypeError(`not bytes: ${JSON.stringify(value)}`);
  }
  const { hex, utf8, base64 } = value;
  if (typeof hex === "string") return Uint8Array.fromHex(hex);
  if (typeof utf8 === "string") return new TextEncoder().encode(utf8);
  if (typeof base64 === "string") return Uint8Array.fromBase64(base64);
  return fill(Number(value["fill"]), Number(value["offset"] ?? 0));
}

export const encode = (bytes: Uint8Array): JsonObject => ({
  base64: bytes.toBase64(),
});

// A put's bytes as a stream: its chunks, and whether it ends with a close
// or an error. Plain bytes are one chunk that closes.
export interface Chunks {
  readonly chunks: readonly Uint8Array[];
  readonly end: "close" | "error";
}

export function chunksOf(value: Json): Chunks {
  if (isObject(value) && Array.isArray(value["chunks"])) {
    const end = value["end"] === "error" ? "error" : "close";
    return { chunks: value["chunks"].map((one) => decode(one)), end };
  }
  return { chunks: [decode(value)], end: "close" };
}

// The canonical form of a put's bytes, as a testee is sent them.
export function canonicalChunks(value: Json): JsonObject {
  const { chunks, end } = chunksOf(value);
  return { chunks: chunks.map((one) => encode(one)), end };
}

// A request as a port takes it: each `{ "base64" }` in it as its bytes.
export function native(value: Json): unknown {
  if (isBytes(value) && "base64" in value) return decode(value);
  if (Array.isArray(value)) return value.map((item) => native(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, native(item)]),
  );
}

// The bytes of a call as the stream a port reads.
export function streamOf(bytes: Json): ReadableStream<Uint8Array> {
  const { chunks, end } = chunksOf(bytes);
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (end === "close") controller.close();
      else controller.error(new Error("the bytes ended in an error"));
    },
  });
}
