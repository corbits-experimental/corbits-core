import { CodecError } from "./codec.ts";

// The one CBOR encoding a node writes, pinned by
// conformance/codec/cbor-encoded.jsonl: definite lengths, a safe integer
// in its shortest head, any other number a float64, an object's keys in
// the order JCS sorts them, so a small device decodes only what it is
// sent.

const encoder = new TextEncoder();

class Writer {
  private bytes = new Uint8Array(256);
  private view = new DataView(this.bytes.buffer);
  length = 0;

  private room(n: number): void {
    if (this.length + n <= this.bytes.length) return;
    const grown = new Uint8Array(
      Math.max(this.bytes.length * 2, this.length + n),
    );
    grown.set(this.bytes);
    this.bytes = grown;
    this.view = new DataView(grown.buffer);
  }

  head(major: number, n: number): void {
    const type = major << 5;
    this.room(9);
    if (n < 24) {
      this.bytes[this.length++] = type | n;
    } else if (n < 0x100) {
      this.bytes[this.length++] = type | 24;
      this.bytes[this.length++] = n;
    } else if (n < 0x1_0000) {
      this.bytes[this.length++] = type | 25;
      this.view.setUint16(this.length, n);
      this.length += 2;
    } else if (n < 0x1_0000_0000) {
      this.bytes[this.length++] = type | 26;
      this.view.setUint32(this.length, n);
      this.length += 4;
    } else {
      this.bytes[this.length++] = type | 27;
      this.view.setBigUint64(this.length, BigInt(n));
      this.length += 8;
    }
  }

  raw(bytes: Uint8Array): void {
    this.room(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }

  float(n: number): void {
    this.room(9);
    this.bytes[this.length++] = 0xfb;
    this.view.setFloat64(this.length, n);
    this.length += 8;
  }

  done(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

export function notInModel(what: string): CodecError {
  return new CodecError("not-in-model", `${what} is no value of the model`);
}

function number(out: Writer, n: number): void {
  if (!Number.isFinite(n)) throw notInModel(String(n));
  if (!Number.isSafeInteger(n)) return out.float(n);
  if (n >= 0) return out.head(0, n);
  out.head(1, -1 - n);
}

function write(out: Writer, value: unknown): void {
  if (value === null) return out.raw(Uint8Array.of(0xf6));
  if (value === false) return out.raw(Uint8Array.of(0xf4));
  if (value === true) return out.raw(Uint8Array.of(0xf5));
  if (typeof value === "number") return number(out, value);
  if (typeof value === "string") {
    if (!value.isWellFormed()) throw notInModel("a lone surrogate");
    const text = encoder.encode(value);
    out.head(3, text.length);
    return out.raw(text);
  }
  if (Array.isArray(value)) {
    out.head(4, value.length);
    for (const item of value as unknown[]) write(out, item);
    return;
  }
  if (typeof value === "object" && !ArrayBuffer.isView(value)) {
    const record = value as Record<string, unknown>;
    // As JSON.stringify does, a key whose value is undefined is absent.
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .toSorted();
    out.head(5, keys.length);
    for (const key of keys) {
      write(out, key);
      write(out, record[key]);
    }
    return;
  }
  throw notInModel(ArrayBuffer.isView(value) ? "bytes" : typeof value);
}

export function encodeCbor(value: unknown): Uint8Array {
  const out = new Writer();
  write(out, value);
  return out.done();
}
