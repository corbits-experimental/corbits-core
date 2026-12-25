import { bytes, type Blobs, type Event, type LogStore } from "../../index.ts";
import type { ScenarioEvent } from "../scenarios.ts";
import { isRecord } from "./assert.ts";
import { mapBlobs } from "./map-blobs.ts";

// What a scenario's world holds of the run's bytes, and how its JSON writes
// what JSON has no form for: bytes a port's output hands over, and a log
// kept in a format its reader does not know.

// A store of the run's blobs, `held` each blob's stored form as hex by its
// name; a put is kept under the name its bytes and a new salt give it.
export const scenarioBlobs = (held: Readonly<Record<string, string>>): Blobs =>
  mapBlobs(
    new Map(
      Object.entries(held).map(([name, hex]) => [
        name,
        Uint8Array.fromHex(hex),
      ]),
    ),
  );

// `value` with each `{ "$bytes": <hex>, "mediaType" }`, beside whatever else
// its object holds, in place of the bytes an adapter hands over, and each
// `{ "$repeat": [text, n] }` as that text n times over.
export function withPending(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => withPending(item));
  if (!isRecord(value)) return value;
  const { $bytes: hex, $repeat: repeat, mediaType, ...rest } = value;
  if (Array.isArray(repeat)) return String(repeat[0]).repeat(Number(repeat[1]));
  if (typeof hex === "string") {
    const handed = bytes(Uint8Array.fromHex(hex), String(mediaType));
    return { ...rest, ...handed };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withPending(item)]),
  );
}

// `store`, each starting event whose entry gives a `v` read back with it: a
// log another release wrote, which no store here would take.
export function inFormats<S extends LogStore>(
  store: S,
  log: readonly ScenarioEvent[],
): S {
  const formats = new Map(log.map((entry) => [entry.seq, entry.v]));
  if (log.every((entry) => entry.v === undefined)) return store;
  const read: LogStore["read"] = async (req, signal) => {
    const events = await store.read(req, signal);
    return events.map((event) => {
      const v = formats.get(event.seq);
      return v === undefined
        ? event
        : (Object.assign({}, event, { v }) as Event);
    });
  };
  return { ...store, read };
}
