import {
  blobName,
  jcs,
  jcsBytes,
  matchName,
  matchWord,
  nameRefusal,
  parseWord,
  patternRefusal,
  servedRange,
  SPILL_OVER_BYTES,
  wordPatternRefusal,
  type ByteRange,
} from "../index.ts";
import { cborCodec } from "../internal/codec/cbor.ts";
import { CodecError, type Codec } from "../internal/codec/codec.ts";
import { jsonCodec } from "../internal/codec/json.ts";
import {
  endpointRefusal,
  isBearerToken,
} from "../internal/transport/endpoint.ts";
import {
  decodeFrame,
  encodeFrame,
  type Frame,
} from "../internal/transport/frames.ts";
import type {
  EndpointGiven,
  HexGiven,
  MatchGiven,
  NameGiven,
} from "./fixtures.ts";

// The reference's answer to each pure subject over values (manifest.json
// `subject`): blobs, sizes, codecs, names and the transport's pure reads.
// Each takes a row's `given` and answers as the row's `answer` is written.

type Subject = (given: never) => unknown;

const refused = (code: string) => ({ refused: { code } });

// A decoding as JCS reads it, or the fault the codec refuses it with.
const decoded =
  (codec: Codec) =>
  ({ hex }: HexGiven): unknown => {
    try {
      return { jcs: jcs(codec.decode(Uint8Array.fromHex(hex))) };
    } catch (error) {
      if (!(error instanceof CodecError)) throw error;
      return refused(error.fault);
    }
  };

// A value of the model comes back from both of the node's codecs as JCS
// reads it; the two must agree.
function roundTrip(given: unknown): string {
  const [json, cbor] = [jsonCodec, cborCodec].map((codec) =>
    jcs(codec.decode(codec.encode(given))),
  );
  if (json !== cbor)
    throw new Error(`json gives ${String(json)}, cbor ${String(cbor)}`);
  return json ?? "";
}

function nameJudged({ grammar, value }: NameGiven): unknown {
  const refusal =
    grammar === "name"
      ? nameRefusal(value)
      : grammar === "pattern"
        ? patternRefusal(value)
        : wordPatternRefusal(value);
  return refusal === undefined ? "accepted" : refused(refusal.reason);
}

// A frame is shown with its bytes as hex; a frame read back must encode to
// the same bytes, as the format has one encoding of each frame.
function frame({ hex }: HexGiven): unknown {
  let read: Frame;
  try {
    read = decodeFrame(Uint8Array.fromHex(hex));
  } catch {
    return refused("malformed");
  }
  const again = encodeFrame(read).toHex();
  if (again !== hex) throw new Error(`the frame encodes back as ${again}`);
  if ("body" in read) return { ...read, body: read.body.toHex() };
  return "bytes" in read ? { ...read, bytes: read.bytes.toHex() } : read;
}

export const VALUE_SUBJECTS: Readonly<Record<string, Subject>> = {
  // A blob's name from its salt and content as hex, so the stored layout is
  // checked byte for byte.
  "blobs.name": ({ salt, content }: { salt: string; content: string }) => {
    const bytes = Uint8Array.fromHex(content);
    const stored = new Uint8Array([...Uint8Array.fromHex(salt), ...bytes]);
    return { blob: blobName(stored), size: bytes.length };
  },
  "blobs.servedRange": ({ size, range }: { size: number; range?: ByteRange }) =>
    servedRange(size, range),
  // A value's size from the row's raw JSON text, which keeps what parsing
  // into a row would lose.
  "value.size": ({ raw }: { raw: string }) => {
    const value: unknown = JSON.parse(raw);
    const bytes = jcsBytes(value);
    return { jcs: jcs(value), bytes, spills: bytes > SPILL_OVER_BYTES };
  },
  "codec.json.decode": decoded(jsonCodec),
  "codec.cbor.decode": decoded(cborCodec),
  "codec.cbor.encode": (given: unknown) => ({
    hex: cborCodec.encode(given).toHex(),
  }),
  "codec.round-trip": roundTrip,
  "name.judge": nameJudged,
  "name.word": (given: string) => {
    const read = parseWord(given);
    return read.ok ? read.word : refused(read.refusal.reason);
  },
  "name.match": ({ grammar, pattern, value }: MatchGiven) =>
    grammar === "name" ? matchName(pattern, value) : matchWord(pattern, value),
  "transport.endpoint": ({ endpoint, ...options }: EndpointGiven) => {
    const reason = endpointRefusal(endpoint, options)?.reason;
    return reason === undefined ? "accepted" : refused(reason);
  },
  "transport.token": isBearerToken,
  "transport.frame": frame,
};
