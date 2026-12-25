import { type } from "arktype";
import { safeInteger } from "./misc.ts";

// A blob's name: `sha256-` and the hex SHA-256 of its stored bytes, 16
// random bytes then its content.
export const BlobName = type(/^sha256-[0-9a-f]{64}$/u);

// A media type, `type/subtype` in RFC 6838's restricted names, the
// alphabet spelled out so every regex engine reads the same one.
export const MediaType = type(
  /^[0-9A-Za-z][0-9A-Za-z!#$&^_.+-]{0,126}\/[0-9A-Za-z][0-9A-Za-z!#$&^_.+-]{0,126}$/u,
).describe("a media type, type/subtype");

// A bytes value: the blob holding them, what they are,
// and how many there are. Never filled back into its event: a reader opens
// the bytes it wants.
export const BlobDescriptor = type({
  "+": "reject",
  blob: BlobName,
  mediaType: MediaType,
  size: safeInteger(0),
});
export type BlobDescriptor = typeof BlobDescriptor.infer;

// One value of an event's `data` kept in a blob: `path` is its JSON Pointer
// into `data`; `blob` names the blob; `size` is its content's length in
// bytes. Without `mediaType` it is a JSON value the node moved out of the
// log, and the event as stored holds the empty value of the same JSON type
// there. With it, it is a bytes value the payload at `path` names by its
// descriptor, which stays where it is.
export const BlobEntry = type({
  "+": "reject",
  path: "string",
  blob: BlobName,
  size: safeInteger(0),
  "mediaType?": MediaType,
});
export type BlobEntry = typeof BlobEntry.infer;
