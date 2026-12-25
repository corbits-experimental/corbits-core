import {
  BlobName,
  type BlobDescriptor,
  type BlobEntry,
} from "../shapes/blob.ts";
import { childLink } from "../shapes/child-link.ts";
import type { RunId } from "../shapes/ids.ts";
import { type Blobs, type ByteStream } from "../ports/blobs.ts";
import type { BytesReader } from "../ports/driven.ts";
import { payloadPaths, valueAt, type Carrier } from "../events/positions.ts";

// What a writer has the bytes of: a buffer, or a `Blob` (a file, say), whose
// size is known before its first byte is read, or a stream of bytes still
// being made (a recording, say), counted as they are put.
export type ByteSource = Uint8Array | Blob | ByteStream;

// The size of `source` when it is known before its bytes.
export function sizeOf(source: ByteSource): number | undefined {
  if (source instanceof Uint8Array) return source.length;
  return source instanceof Blob ? source.size : undefined;
}

// `source` as the stream a put reads.
export function streamOf(source: ByteSource): ByteStream {
  if (source instanceof Uint8Array) return new Blob([source]).stream();
  return source instanceof Blob ? source.stream() : source;
}

const PENDING = Symbol("bytes");

interface Pending {
  readonly [PENDING]: ByteSource;
}

// Bytes a writer hands to the node: a tool's result, an
// operator's input or a start, wherever a descriptor goes, spread where
// the position holds more (`{ name, ...bytes(png, "image/png") }`, `{
// kind: "blob", ...bytes(wav, "audio/wav") }`). The executor, or the
// operator's client, puts them into the run's blobs before the value is
// written and puts the descriptor in their place, so a value written never
// holds bytes.
// A stream's size is not known until it is put: the descriptor put
// answers states it.
export function bytes(source: ByteSource, mediaType: string): BlobDescriptor {
  const size = sizeOf(source) ?? 0;
  const pending = { blob: "", mediaType, size, [PENDING]: source };
  return pending as BlobDescriptor;
}

const isPending = (value: object): value is Pending & Record<string, unknown> =>
  PENDING in value;

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Whether `value` holds bytes a writer has not yet handed over.
export function hasBytes(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => hasBytes(item));
  if (!plain(value)) return false;
  return (
    isPending(value) || Object.values(value).some((item) => hasBytes(item))
  );
}

// What puts a writer's bytes into a run: the descriptor of the blob.
export type PutBytes = (
  source: ByteSource,
  mediaType: string,
  signal?: AbortSignal,
) => Promise<BlobDescriptor>;

// `value` with each of `bytes`'s results replaced by the descriptor `put`
// answers.
export async function withBytes<T>(
  value: T,
  put: PutBytes,
  signal?: AbortSignal,
): Promise<T> {
  if (!hasBytes(value)) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => withBytes(item, put, signal));
    return (await Promise.all(items)) as T;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.entries(record).map(async ([key, item]) => [
    key,
    await withBytes(item, put, signal),
  ]);
  const out = Object.fromEntries(await Promise.all(entries)) as object;
  if (!isPending(record)) return out as T;
  const { mediaType } = record as unknown as BlobDescriptor;
  return { ...out, ...(await put(record[PENDING], mediaType, signal)) } as T;
}

// The `PutBytes` of a blob store, for run `runId`.
export function putInto(blobs: Pick<Blobs, "put">, runId: RunId): PutBytes {
  return async (source, mediaType, signal) => {
    const size = sizeOf(source);
    const put = {
      runId,
      bytes: streamOf(source),
      ...(size === undefined ? {} : { size }),
    };
    return { ...(await blobs.put(put, signal)), mediaType };
  };
}

const isDescriptor = (value: Record<string, unknown>): boolean =>
  typeof value.blob === "string" &&
  BlobName.allows(value.blob) &&
  typeof value.mediaType === "string" &&
  typeof value.size === "number";

function descriptorsIn(value: unknown, found: BlobDescriptor[]): void {
  if (Array.isArray(value)) {
    for (const item of value) descriptorsIn(item, found);
    return;
  }
  if (!plain(value)) return;
  if (isDescriptor(value)) {
    const { blob, mediaType, size } = value as BlobDescriptor;
    found.push({ blob, mediaType, size });
  }
  for (const item of Object.values(value)) descriptorsIn(item, found);
}

// A ref holds its value as JSON text (`json:`), so its descriptors are
// read out of it.
function payloadValue(value: unknown): unknown {
  if (typeof value !== "string" || !value.startsWith("json:")) return value;
  try {
    return JSON.parse(value.slice("json:".length)) as unknown;
  } catch {
    return undefined;
  }
}

// The bytes values `event` holds: each descriptor in a
// payload, a ref's value included, as an entry at the payload's path. What
// the node lists in an event's `blobs` with `mediaType`, and what it holds
// a run to have.
function bytesEntries(event: Carrier): BlobEntry[] {
  const seen = new Set<string>();
  return payloadPaths(event).flatMap((path) => {
    const found: BlobDescriptor[] = [];
    descriptorsIn(payloadValue(valueAt(event.data, path)), found);
    return found.flatMap(({ blob, mediaType, size }) => {
      const key = `${path} ${blob}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ path, blob, size, mediaType }];
    });
  });
}

// `event` with every bytes value it holds listed in `blobs`, beside what
// was listed.
export function listingBytes<E extends Carrier>(event: E): E {
  const listed = event.blobs ?? [];
  const has = new Set(listed.map(({ path, blob }) => `${path} ${blob}`));
  const added = bytesEntries(event).filter(
    ({ path, blob }) => !has.has(`${path} ${blob}`),
  );
  return added.length === 0
    ? event
    : { ...event, blobs: [...listed, ...added] };
}

// Why `events` cannot be written to run `runId`: a bytes value naming a
// blob the run does not hold, or holds at another size; or undefined.
export async function unheldBytes(
  blobs: Pick<Blobs, "stat"> | undefined,
  runId: RunId,
  events: readonly Carrier[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  const named = events.flatMap((event, index) =>
    [
      ...bytesEntries(event),
      ...(event.blobs ?? []).filter((e) => e.mediaType !== undefined),
    ].map((entry) => ({ index, entry })),
  );
  if (named.length === 0) return undefined;
  const ids = named.map(({ entry }) => entry.blob);
  const sizes = blobs ? await blobs.stat({ runId, ids }, signal) : [];
  const i = named.findIndex(({ entry }, n) => sizes[n] !== entry.size);
  if (i === -1) return undefined;
  const { index, entry } = named[i] as (typeof named)[number];
  const held = sizes[i];
  const what =
    held === undefined
      ? "which the run does not hold"
      : `which the run holds at ${String(held)} bytes`;
  return `events[${String(index)}] names blob ${entry.blob} of ${String(entry.size)} bytes at ${entry.path}, ${what}: put the bytes into the run first`;
}

// Copies blobs of one run into another: a child's input, a child's end to its
// parent, a fork's prefix. A blob belongs to one run
//, so each is read and put into the run it reaches,
// which salts it anew: the copy has a name of its own, and erasing one run
// leaves no name in another that its content could be checked against.
// Answers each name copied and its copy's; a blob the source no longer
// holds is not copied, keeps its name, and reads as absent where it
// arrives.
async function copyBlobs(
  blobs: Pick<Blobs, "get" | "put">,
  from: RunId,
  to: RunId,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const copied = [...new Set(ids)].map(async (blob) => {
    const held = await blobs.get({ runId: from, blob }, signal);
    if (held === undefined) return [];
    const { size, bytes: content } = held;
    const copy = await blobs.put({ runId: to, size, bytes: content }, signal);
    return [[blob, copy.blob] as const];
  });
  return new Map((await Promise.all(copied)).flat());
}

// `value` with every blob name `renamed` holds replaced by its copy's. A
// name is a hash no other text spells, so a value's JSON text, a ref's
// included, is renamed by replacing it wherever it stands.
function renamed<T>(value: T, names: ReadonlyMap<string, string>): T {
  if (names.size === 0) return value;
  let json = JSON.stringify(value);
  for (const [from, to] of names) json = json.replaceAll(from, to);
  return JSON.parse(json) as T;
}

// `carriers` of run `from` as run `to` holds them: every blob their `blobs`
// lists copied into `to`, and named there wherever they name it.
export async function copyInto<C extends Carrier>(
  blobs: Pick<Blobs, "get" | "put">,
  from: RunId,
  to: RunId,
  carriers: readonly C[],
  signal?: AbortSignal,
): Promise<C[]> {
  const ids = carriers.flatMap((c) => (c.blobs ?? []).map(({ blob }) => blob));
  const names = await copyBlobs(blobs, from, to, ids, signal);
  return carriers.map((carrier) => renamed(carrier, names));
}

// A value run `from` hands run `to` (a child's input, a child's end), with
// the bytes it names copied into `to` and named there.
export async function handOff<C extends Carrier>(
  blobs: Pick<Blobs, "get" | "put"> | undefined,
  from: RunId,
  to: RunId,
  carrier: C,
  signal?: AbortSignal,
): Promise<C> {
  const ids = bytesEntries(carrier).map(({ blob }) => blob);
  if (blobs === undefined || ids.length === 0) return carrier;
  return renamed(carrier, await copyBlobs(blobs, from, to, ids, signal));
}

// A child's `run.started` brings copies of the bytes its input names from
// its parent, under names of its own; any other run's start brings none.
export function handOffStart<
  C extends Carrier & { data: { trigger: unknown } },
>(
  blobs: Pick<Blobs, "get" | "put"> | undefined,
  runId: RunId,
  started: C,
  signal?: AbortSignal,
): Promise<C> {
  const link = childLink(started.data.trigger);
  if (link === undefined) return Promise.resolve(started);
  return handOff(blobs, link.parentRunId, runId, started, signal);
}

// A read of bytes the run does not hold: erased, or never put.
export class BytesAbsent extends Error {
  readonly code = "absent";
  constructor(runId: RunId, blob: string) {
    super(`run ${runId} does not hold blob ${blob}`);
    this.name = "BytesAbsent";
  }
}

// The `BytesReader` of run `runId` over its blob store; with none, every
// read is absent.
export function bytesReader(
  blobs: Pick<Blobs, "get"> | undefined,
  runId: RunId,
): BytesReader {
  return {
    open: async ({ blob }, range, signal) => {
      const req = { runId, blob, ...(range === undefined ? {} : { range }) };
      const held = await blobs?.get(req, signal);
      if (held === undefined) throw new BytesAbsent(runId, blob);
      return held.bytes;
    },
  };
}
