import {
  bytes,
  joinBytes,
  writeBlob,
  type Blobs,
  type Event,
  type LogStore,
} from "../../index.ts";
import { bodyOf, SALT_BYTES } from "../../internal/blobs/stored.ts";
import type { ScenarioEvent } from "../scenarios.ts";
import { isRecord } from "./assert.ts";

// What a scenario's world holds of the run's bytes, and how its JSON writes
// what JSON has no form for: bytes a port's output hands over, and a log
// kept in a format its reader does not know.

// A store of the run's blobs, `held` each blob's stored form as hex by its
// name; a put is kept under the name its bytes and a new salt give it.
export function scenarioBlobs(held: Readonly<Record<string, string>>): Blobs {
  const kept = new Map<string, Uint8Array>(
    Object.entries(held).map(([name, hex]) => [name, Uint8Array.fromHex(hex)]),
  );
  const forget = (): Promise<void> => {
    kept.clear();
    return Promise.resolve();
  };
  return {
    put: async (req) => {
      const chunks: Uint8Array[] = [];
      const put = await writeBlob(req, (chunk) => void chunks.push(chunk));
      kept.set(put.blob, joinBytes(chunks));
      return put;
    },
    get: (req) => {
      const stored = kept.get(req.blob);
      return Promise.resolve(stored && bodyOf(stored, req));
    },
    stat: ({ ids }) =>
      Promise.resolve(
        ids.map((id) => {
          const stored = kept.get(id);
          return stored && stored.length - SALT_BYTES;
        }),
      ),
    delete: forget,
    close: forget,
  };
}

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
