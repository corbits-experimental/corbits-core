import { listingBytes, unheldBytes } from "./bytes.ts";
import { jcs, jcsBytes } from "../shapes/jcs.ts";
import type { RunId } from "../shapes/ids.ts";
import type { BlobEntry, Blobs } from "../ports/blobs.ts";
import { isPosition, type ValueRef } from "../shapes/value-ref.ts";
import {
  emptyOf,
  isEmpty,
  isSpillable,
  payloadPaths,
  valueAt,
  withValue,
  type Carrier,
} from "../events/positions.ts";
import { blobName, byteStream, readAll, SALT_BYTES } from "./stored.ts";

export { takingBack } from "./taking-back.ts";

// An event as stored is at most this many bytes of its JCS.
export const MAX_EVENT_BYTES = 262_144;

// A payload whose JCS is over this many bytes leaves the log for the run's
// blobs, when its node has a blob store, unless the node is told otherwise
// (`spill`).
export const SPILL_OVER_BYTES = 16_384;

// How a node with a blob store spills: payloads whose JCS is over `over`
// bytes go to blobs; 0 sends every payload, so a run can be wholly erased.
export interface SpillOptions {
  readonly over?: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// The entries of `event` that name a JSON value moved out of the log, not a
// bytes value, which stays where it is.
export const valueEntries = (event: Carrier): BlobEntry[] =>
  (event.blobs ?? []).filter(({ mediaType }) => mediaType === undefined);

// The event as a store keeps it: every value its `blobs` names emptied.
function emptied<E extends Carrier>(event: E): E {
  let { data } = event;
  for (const { path } of valueEntries(event)) {
    const value = valueAt(data, path);
    if (isSpillable(value)) data = withValue(data, path, emptyOf(value));
  }
  return data === event.data ? event : { ...event, data };
}

// Each payload not yet named whose JCS is over `over` bytes, and that JCS.
function overflowing(
  event: Carrier,
  over: number,
): { path: string; json: string }[] {
  const named = new Set(valueEntries(event).map(({ path }) => path));
  return payloadPaths(event).flatMap((path) => {
    const value = valueAt(event.data, path);
    if (named.has(path) || !isSpillable(value) || isEmpty(value)) return [];
    const json = jcs(value);
    return encoder.encode(json).length > over ? [{ path, json }] : [];
  });
}

// The JCS bytes `event` takes in a store once every payload over `over` is
// in blobs: with no blob store (`over` undefined), as it stands.
function storedBytes(event: Carrier, over?: number): number {
  let { data } = emptied(event);
  for (const { path } of over === undefined ? [] : overflowing(event, over)) {
    data = withValue(data, path, emptyOf(valueAt(data, path) as object));
  }
  return jcsBytes({ ...event, data });
}

// Whether `event` carries `sigs` and is too large even with every payload
// in blobs: signatures are not a payload, so no blob store makes room.
export function signedOver(event: Carrier, room = 0): boolean {
  const sigs =
    valueAt(event.data, "/sigs") ?? valueAt(event.data, "/answer/sigs");
  return sigs !== undefined && storedBytes(event, 0) + room > MAX_EVENT_BYTES;
}

// What a writer is told of `sigs` that leave an event no room.
export const SIGS_FIX =
  ": its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures";

// Why `event` cannot be stored, or undefined: the words the executor, a
// node and the hub refuse a large event or input with (`too-large`).
// `room` is what its envelope will add, for an input that has none yet.
export function tooLarge(
  event: Carrier,
  over?: number,
  room = 0,
): string | undefined {
  const bytes = storedBytes(event, over) + room;
  if (bytes <= MAX_EVENT_BYTES) return undefined;
  const fix = signedOver(event, room)
    ? SIGS_FIX
    : over === undefined
      ? ": give the node a blob store (ports.blobs) and its payloads leave the log"
      : "";
  return `${event.kind} is ${String(bytes)} bytes, over the ${String(MAX_EVENT_BYTES)} an event may be${fix}`;
}

// What a node does before it seals and appends: every
// bytes value an event holds is listed, every payload over the threshold
// goes to the run's blobs as its JCS and the event names it; a value
// already named (an input its node spilled) is only emptied.
export async function spillEvents<E extends Carrier>(
  blobs: Blobs,
  runId: RunId,
  events: readonly E[],
  options: SpillOptions = {},
  signal?: AbortSignal,
): Promise<E[]> {
  const over = options.over ?? SPILL_OVER_BYTES;
  return await Promise.all(
    events.map(async (event) => {
      const listed = listingBytes(event);
      const added = await Promise.all(
        overflowing(listed, over).map(async ({ path, json }) => {
          const encoded = encoder.encode(json);
          const size = encoded.length;
          const bytes = byteStream(encoded);
          const { blob } = await blobs.put({ runId, size, bytes }, signal);
          return { path, blob, size };
        }),
      );
      const named = [...(listed.blobs ?? []), ...added];
      return emptied(named.length === 0 ? listed : { ...listed, blobs: named });
    }),
  );
}

// Why a node does not write an event an operator asked for: it is too large
// for an event, or names bytes the run does not hold.
export interface SpillRefusal {
  readonly code: "too-large" | "blob-not-held";
  readonly message: string;
}

// One event a node writes, its bytes listed and its large payloads in the
// node's blobs, or why not; `room` is kept for an envelope still to come.
export async function spillOne<E extends Carrier>(
  node: {
    readonly ports: { readonly blobs?: Blobs | undefined };
    readonly spill?: SpillOptions | undefined;
  },
  runId: RunId,
  event: E,
  room: number | undefined,
  signal?: AbortSignal,
): Promise<E | SpillRefusal> {
  const { blobs } = node.ports;
  const over = blobs && (node.spill?.over ?? SPILL_OVER_BYTES);
  const large = tooLarge(event, over, room);
  if (large !== undefined) return { code: "too-large", message: large };
  const unheld = await unheldBytes(blobs, runId, [event], signal);
  if (unheld !== undefined) return { code: "blob-not-held", message: unheld };
  if (blobs === undefined) return event;
  const [spilled = event] = await spillEvents(
    blobs,
    runId,
    [event],
    node.spill,
    signal,
  );
  return spilled;
}

// A value whose blob a reader could not get: erased, or never there. `seq`
// is absent for an input not yet in a log.
export interface AbsentValue {
  readonly seq?: number;
  readonly kind: string;
  readonly path: string;
  readonly blob: string;
}

// Every value `events` name that holds the empty value of its type: what a
// reader of stored events lacks, and after filling, what was not there.
export function absentValues(
  events: readonly (Carrier & { readonly seq?: number })[],
): AbsentValue[] {
  return events.flatMap((event) =>
    valueEntries(event)
      .filter(({ path }) => isEmpty(valueAt(event.data, path)))
      .map(({ path, blob }): AbsentValue => {
        const { seq, kind } = event;
        return seq === undefined
          ? { kind, path, blob }
          : { seq, kind, path, blob };
      }),
  );
}

// Whether an event holds a value its `blobs` names: it has been filled, and
// is no longer what its chain covers.
export function isFilled(event: Carrier): boolean {
  return valueEntries(event).some(
    ({ path }) => !isEmpty(valueAt(event.data, path)),
  );
}

// The value a blob holds, read whole as stored and checked against its
// name, or undefined when the run does not hold it.
async function valueOf(
  blobs: Pick<Blobs, "get">,
  runId: RunId,
  entry: BlobEntry,
  signal?: AbortSignal,
): Promise<{ value: unknown } | undefined> {
  const { blob } = entry;
  const held = await blobs.get({ runId, blob, stored: true }, signal);
  if (held === undefined) return undefined;
  const stored = await readAll(held.bytes);
  if (blobName(stored) !== blob) {
    throw new Error(`blob ${blob} is not the bytes it names`);
  }
  const json = decoder.decode(stored.subarray(SALT_BYTES));
  return { value: JSON.parse(json) as unknown };
}

// What a run's `values.erased` records cover: every
// value of an event at or before `through`, each value `named` lists as
// `<seq> <path>`, and the bytes `blobs` names.
export interface Erased {
  readonly through: number;
  readonly named: ReadonlySet<string>;
  readonly blobs: ReadonlySet<string>;
}

const valueKey = (seq: number, path: string): string =>
  `${String(seq)} ${path}`;

// What the records among `events` cover.
export function erasedBy(
  events: readonly (Carrier & { readonly seq?: number })[],
): Erased {
  let through = 0;
  const named = new Set<string>();
  const blobs = new Set<string>();
  for (const event of events) {
    if (event.kind !== "values.erased" || event.seq === undefined) continue;
    const { values } = event.data as { values?: ValueRef[] };
    if (values === undefined) through = Math.max(through, event.seq);
    for (const ref of values ?? []) {
      if (isPosition(ref)) named.add(valueKey(ref.seq, ref.path));
      else blobs.add(ref.blob);
    }
  }
  return { through, named, blobs };
}

export function isErased(
  erased: Erased,
  seq: number | undefined,
  path: string,
): boolean {
  if (seq === undefined) return false;
  return seq <= erased.through || erased.named.has(valueKey(seq, path));
}

// `events` with each value their blobs hold put back, checked against its
// name; a value whose blob is gone, or that a record in `erased` covers
// whatever the store holds, stays empty and is listed in `absent`. A bytes
// value is never put back: its descriptor is the value. `erased` is what
// the records among `events` cover unless given, for a reader whose
// events end before the run's do.
export async function fillEvents<E extends Carrier & { readonly seq?: number }>(
  blobs: Pick<Blobs, "get">,
  runId: RunId,
  events: readonly E[],
  signal?: AbortSignal,
  erased: Erased = erasedBy(events),
): Promise<{ events: E[]; absent: AbsentValue[] }> {
  const wanted = events.flatMap((event, i) =>
    valueEntries(event)
      .filter(({ path }) => !isErased(erased, event.seq, path))
      .map((entry) => ({ i, entry })),
  );
  if (wanted.length === 0) {
    return { events: [...events], absent: absentValues(events) };
  }
  const values = await Promise.all(
    wanted.map(({ entry }) => valueOf(blobs, runId, entry, signal)),
  );
  const filled = [...events];
  for (const [n, { i, entry }] of wanted.entries()) {
    const held = values[n];
    if (held === undefined) continue;
    const event = filled[i] as E;
    filled[i] = {
      ...event,
      data: withValue(event.data, entry.path, held.value),
    };
  }
  return { events: filled, absent: absentValues(filled) };
}
