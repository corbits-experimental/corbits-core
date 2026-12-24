import { type } from "arktype";
import { RunId } from "../shapes/ids.ts";
import { safeInteger } from "../shapes/misc.ts";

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

// Bytes as they stream, one piece at a time.
export type ByteStream = ReadableStream<Uint8Array>;

// Part of a blob's content: `length` bytes from `offset`, both counted in
// the content, never in what the store holds before it.
export const ByteRange = type({
  "+": "reject",
  offset: safeInteger(0),
  length: safeInteger(0),
});
export type ByteRange = typeof ByteRange.infer;

// `blobs.put`: one blob's content, `size` bytes when the
// sender knows them before the first, or however many come before the
// bytes end when it does not. `stored`, which only a node sends, restoring
// a run's own blobs from an export, gives the bytes as stored, salt first,
// so each keeps the name its run's log holds; `size` is still the
// content's. A copy into another run is put plain and salted anew.
export interface PutBlobRequest {
  readonly runId: RunId;
  readonly size?: number;
  readonly bytes: ByteStream;
  readonly stored?: true;
}

// What a put's request is before its bytes on the binding.
export const PutBlobHead = type({
  "+": "reject",
  runId: RunId,
  "size?": safeInteger(0),
});
export type PutBlobHead = typeof PutBlobHead.infer;

// The name a put's content is kept under, and how many bytes of content
// came: what a descriptor of them states.
export const PutBlobResult = type({
  "+": "reject",
  blob: BlobName,
  size: safeInteger(0),
});
export type PutBlobResult = typeof PutBlobResult.infer;

// `blobs.get`: one blob's content, or the `range` of it. `stored` asks for
// the whole of what the store holds, salt first, so the reader can hash it
// against the name; it takes no range.
export const GetBlobRequest = type({
  "+": "reject",
  runId: RunId,
  blob: BlobName,
  "range?": ByteRange,
  "stored?": "true",
});
export type GetBlobRequest = typeof GetBlobRequest.infer;

// A get's answer: `size` is the content's whole length, whatever was
// asked, and comes before the bytes.
export interface BlobBody {
  readonly size: number;
  readonly bytes: ByteStream;
}

// What a get's answer is before its bytes on the binding.
export const BlobHead = type({ "+": "reject", size: safeInteger(0) });
export type BlobHead = typeof BlobHead.infer;

// `blobs.stat`: the content size of each blob named, in the order asked.
export const StatBlobsRequest = type({
  "+": "reject",
  runId: RunId,
  ids: BlobName.array(),
});
export type StatBlobsRequest = typeof StatBlobsRequest.infer;

// `logStore.delete`: everything the store keeps of one run. The inbox's
// and the blob store's `delete` and `close` take it too.
export const DeleteRunRequest = type({ runId: RunId });
export type DeleteRunRequest = typeof DeleteRunRequest.infer;

// `blobs.delete`: the named blobs of one run, every blob
// of it but those in `except`, or every blob of it when neither is given.
// Closed, so a store that does not know `ids` or `except` refuses the
// request instead of deleting the whole run's content; never both.
export const DeleteBlobsRequest = type({
  "+": "reject",
  runId: RunId,
  "ids?": BlobName.array(),
}).or({ "+": "reject", runId: RunId, except: BlobName.array() });
export type DeleteBlobsRequest = typeof DeleteBlobsRequest.infer;

// Where a run's bytes and large values live. A blob
// belongs to one run. `put` takes content and answers its name and size:
// the store adds the salt, hashes and counts as the bytes stream, and keeps
// nothing unless they ended, and ended at `size` when it was stated
// (`writeBlob`). The node bounds a put's bytes before a store sees them. `get` answers undefined for a blob the
// run does not hold, `stat` undefined for each such name; `delete` of a
// blob the store does not hold succeeds. `close` deletes every blob of
// the run and closes it for the store's life: a put for it that begins
// later, or answers after the close, rejects with `RunClosedError` and
// keeps nothing. Only the node calls it, for a run erased whole or
// deleted; a repeat is no error and deletes what a put whose writer died
// part way left.
export interface Blobs {
  put(req: PutBlobRequest, signal?: AbortSignal): Promise<PutBlobResult>;
  get(req: GetBlobRequest, signal?: AbortSignal): Promise<BlobBody | undefined>;
  stat(
    req: StatBlobsRequest,
    signal?: AbortSignal,
  ): Promise<(number | undefined)[]>;
  delete(req: DeleteBlobsRequest, signal?: AbortSignal): Promise<void>;
  close(req: DeleteRunRequest, signal?: AbortSignal): Promise<void>;
}
