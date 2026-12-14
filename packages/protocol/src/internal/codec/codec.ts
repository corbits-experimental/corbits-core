// How a value of the binding travels as bytes. The model is
// the JSON data model narrowed: null, booleans, finite doubles (-0 is 0),
// strings of Unicode scalar values, arrays, and objects with unique string
// keys in no order, nested at most MAX_DEPTH deep. It has no bytes, no
// integer type and no undefined. For every model value v,
// jcs(decode(encode(v))) = jcs(v); `decode` refuses what the model lacks,
// so no codec carries a value another cannot.

export interface Codec {
  // Names the codec per call (RFC 6838), where the transport carries it.
  readonly mediaType: string;
  encode(value: unknown): Uint8Array;
  decode(bytes: Uint8Array): unknown;
}

// Why bytes are no value of the model, or a value has no encoding: the
// code is protocol (conformance/codec/*.jsonl), the message this
// implementation's own.
export type CodecFault =
  "malformed" | "too-deep" | "duplicate-key" | "not-in-model";

export class CodecError extends Error {
  constructor(
    readonly fault: CodecFault,
    message: string,
  ) {
    super(message);
    this.name = "CodecError";
  }
}

// An entry of an object being read, refused if its key was read already.
// The object is built with `fromEntries`, so a key `__proto__` is an own
// key, as JSON.parse makes it.
export function addEntry(
  entries: Map<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (entries.has(key)) {
    throw new CodecError(
      "duplicate-key",
      `the key ${JSON.stringify(key)} appears twice in one object`,
    );
  }
  entries.set(key, value);
}

// A number read from the wire, as the model holds it.
export function modelNumber(n: number): number {
  if (!Number.isFinite(n)) {
    throw new CodecError("not-in-model", `${String(n)} is not a finite number`);
  }
  return n === 0 ? 0 : n;
}
