import { expect, test } from "bun:test";
import { codecCases } from "../conformance/cases/codec.ts";
import { conformance } from "../conformance/bun.ts";
import { cborCodec } from "../internal/codec/cbor.ts";
import { CodecError } from "../internal/codec/codec.ts";
import { jsonCodec } from "../internal/codec/json.ts";

for (const codec of [jsonCodec, cborCodec]) {
  conformance(
    codec.mediaType,
    () => Promise.resolve({ port: codec }),
    codecCases,
  );
}

test("CBOR encodes nothing outside the model: bytes, NaN, Infinity, a lone surrogate [wire.codec.model]", () => {
  for (const value of [new Uint8Array([1]), NaN, Infinity, "\uD800"]) {
    expect(() => cborCodec.encode(value)).toThrow(CodecError);
  }
});
