import { jcs } from "../../internal/shapes/jcs.ts";
import { CodecError, type Codec } from "../../internal/codec/codec.ts";
import { MAX_DEPTH } from "../../internal/events/schema.ts";
import { goldenLogs } from "../golden.ts";
import { readVectors } from "../vectors.ts";
import { check, equal } from "./assert.ts";
import type { Case } from "./support.ts";

// What every codec promises: a value of the model comes
// back as it went, as JCS reads it, and nothing outside the model decodes.
// The vectors of the spec's own codecs, `codec/json.jsonl` and
// `codec/cbor.jsonl`, are pinned by the protocol's tests.

function roundTrips(codec: Codec, value: unknown, what: string): void {
  equal(jcs(codec.decode(codec.encode(value))), jcs(value), what);
}

function nested(depth: number): unknown {
  let value: unknown = null;
  for (let i = 0; i < depth; i += 1) value = [value];
  return value;
}

export const codecCases: readonly Case<Codec>[] = [
  {
    name: "every value of codec/values.jsonl decodes from its encoding as JCS reads it",
    rules: ["wire.codec.round-trip"],
    run: (codec) => {
      for (const row of readVectors<unknown, string>("codec/values.jsonl")) {
        equal(jcs(codec.decode(codec.encode(row.given))), row.answer, row.name);
      }
      return Promise.resolve();
    },
  },
  {
    name: "every event of every golden log decodes from its encoding as JCS reads it",
    rules: ["wire.codec.round-trip"],
    run: (codec) => {
      for (const [log, events] of Object.entries(goldenLogs)) {
        for (const event of events) {
          roundTrips(codec, event, `${log} event ${String(event.seq)}`);
        }
      }
      return Promise.resolve();
    },
  },
  {
    name: "a value nested deeper than 64 arrays and objects is refused with a `CodecError`: by `encode`, or by `decode` with the fault `too-deep`",
    rules: ["wire.codec.decode.refuses", "wire.codec.decode.refuses#too-deep"],
    run: (codec) => {
      let bytes: Uint8Array;
      try {
        bytes = codec.encode(nested(MAX_DEPTH + 1));
      } catch (error) {
        check(
          error instanceof CodecError,
          "an encoder refuses with a CodecError",
        );
        return Promise.resolve();
      }
      try {
        codec.decode(bytes);
      } catch (error) {
        check(
          error instanceof CodecError && error.fault === "too-deep",
          `refused as too-deep, not ${String(error)}`,
        );
        return Promise.resolve();
      }
      throw new Error("decoded a value too deep for the model");
    },
  },
];
