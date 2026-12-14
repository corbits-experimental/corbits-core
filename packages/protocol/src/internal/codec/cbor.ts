import { MAX_DEPTH } from "../events/schema.ts";
import { encodeCbor, notInModel } from "./cbor-encode.ts";
import { addEntry, CodecError, modelNumber, type Codec } from "./codec.ts";

// `application/cbor` (RFC 8949). A node encodes one profile
// (cbor-encode.ts). Decoding takes any form of the model's values: every
// integer width, half and single floats, indefinite lengths; it refuses
// byte strings, tags, undefined and an integer no double holds exactly.

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Reader {
  at = 0;
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(n: number): void {
    if (this.at + n > this.bytes.length) {
      throw new CodecError("malformed", "the bytes end inside a value");
    }
  }

  private byte(): number {
    this.need(1);
    return this.bytes[this.at++] ?? 0;
  }

  // The head's argument; undefined for an indefinite length (31).
  private argument(info: number): bigint | undefined {
    if (info < 24) return BigInt(info);
    const width = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (info === 31) return undefined;
    if (width === undefined) {
      throw new CodecError(
        "malformed",
        `additional information ${String(info)} is reserved`,
      );
    }
    this.need(width);
    const at = this.at;
    this.at += width;
    if (width === 1) return BigInt(this.view.getUint8(at));
    if (width === 2) return BigInt(this.view.getUint16(at));
    if (width === 4) return BigInt(this.view.getUint32(at));
    return this.view.getBigUint64(at);
  }

  private length(info: number): number | undefined {
    const n = this.argument(info);
    if (n === undefined) return undefined;
    // No length can be longer than the bytes left, so a huge one is
    // refused before anything is allocated for it.
    if (n > BigInt(this.bytes.length - this.at)) {
      throw new CodecError("malformed", "a length runs past the bytes");
    }
    return Number(n);
  }

  value(depth: number): unknown {
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 0x1f;
    switch (major) {
      case 0:
      case 1:
        return integer(major, this.argument(info));
      case 2:
        throw notInModel("a byte string");
      case 3:
        return this.text(info);
      case 4:
      case 5:
        if (depth >= MAX_DEPTH) {
          throw new CodecError(
            "too-deep",
            `the value nests deeper than ${String(MAX_DEPTH)} arrays and objects`,
          );
        }
        return major === 4
          ? this.array(info, depth + 1)
          : this.record(info, depth + 1);
      case 6:
        throw notInModel("a tag");
      default:
        return this.simple(info);
    }
  }

  private text(info: number): string {
    const n = this.length(info);
    if (n === undefined) {
      let joined = "";
      for (;;) {
        const initial = this.byte();
        if (initial === 0xff) return joined;
        if (initial >> 5 !== 3 || (initial & 0x1f) === 31) {
          throw new CodecError(
            "malformed",
            "an indefinite string holds a chunk that is not a definite text string",
          );
        }
        joined += this.text(initial & 0x1f);
      }
    }
    const chunk = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    try {
      return utf8.decode(chunk);
    } catch {
      throw new CodecError("malformed", "a text string is not UTF-8");
    }
  }

  private items(info: number, read: () => void): void {
    const n = this.length(info);
    if (n !== undefined) {
      for (let i = 0; i < n; i += 1) read();
      return;
    }
    while (this.bytes[this.at] !== 0xff) read();
    this.at += 1;
  }

  private array(info: number, depth: number): unknown[] {
    const items: unknown[] = [];
    this.items(info, () => {
      this.need(1);
      items.push(this.value(depth));
    });
    return items;
  }

  private record(info: number, depth: number): Record<string, unknown> {
    const entries = new Map<string, unknown>();
    this.items(info, () => {
      this.need(1);
      const key = this.value(depth);
      if (typeof key !== "string")
        throw notInModel("a key that is not a string");
      addEntry(entries, key, this.value(depth));
    });
    return Object.fromEntries(entries);
  }

  private simple(info: number): unknown {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    if (info === 31) {
      throw new CodecError("malformed", "a break outside an indefinite length");
    }
    const width = { 25: 2, 26: 4, 27: 8 }[info];
    if (width === undefined) throw notInModel(`simple value ${String(info)}`);
    this.need(width);
    const at = this.at;
    this.at += width;
    const n =
      width === 2
        ? this.view.getFloat16(at)
        : width === 4
          ? this.view.getFloat32(at)
          : this.view.getFloat64(at);
    return modelNumber(n);
  }
}

// A wire integer as the model's double, refused when no double holds it
// exactly.
function integer(major: number, n: bigint | undefined): number {
  if (n === undefined) {
    throw new CodecError("malformed", "an integer has no indefinite length");
  }
  const value = major === 0 ? n : -1n - n;
  const double = Number(value);
  if (BigInt(double) !== value)
    throw notInModel(`the integer ${String(value)}`);
  return modelNumber(double);
}

export const cborCodec: Codec = {
  mediaType: "application/cbor",
  encode: encodeCbor,
  decode: (bytes) => {
    const reader = new Reader(bytes);
    const value = reader.value(0);
    if (reader.at !== bytes.length) {
      throw new CodecError("malformed", "more bytes after the value");
    }
    return value;
  },
};
