import type { Blobs } from "../ports/blobs.ts";
import type {
  AppendRequest,
  AppendResult,
  LogStore,
} from "../ports/log-store.ts";
import {
  SPILL_OVER_BYTES,
  spillEvents,
  takingBack,
  tooLarge,
  type SpillOptions,
} from "./spill.ts";
import { listingBytes } from "./bytes.ts";

// A node's log store that spills and measures every append: each payload over the node's threshold goes to its blobs, and an
// event that would still be over the size an event may be is answered
// `TooLarge`, naming its index, with nothing written and no blob put.
// Every bytes value an event holds is listed in its `blobs`, so what the
// chain covers names every blob the event does.
// A run erased whole takes no event after its record, a late outcome
// included: it is answered `RunErased`, so nothing it holds escapes the
// record that covers what came before.
// Writers append values inline; only the node, which alone knows its
// threshold, decides what leaves the log. It goes outside `withIntegrity`,
// so what is sealed is what is stored.
export function withSpill(
  store: LogStore,
  blobs: Blobs | undefined,
  spill: SpillOptions = {},
): LogStore {
  return {
    ...store,
    append: async (req, signal) => {
      if (await erasedWhole(store, req, signal)) {
        return { ok: false, error: "RunErased" };
      }
      const over = blobs && (spill.over ?? SPILL_OVER_BYTES);
      const index = req.events.findIndex(
        (event) => tooLarge(event, over) !== undefined,
      );
      if (index !== -1) return { ok: false, error: "TooLarge", index };
      if (!blobs) {
        return store.append(
          { ...req, events: req.events.map(listingBytes) },
          signal,
        );
      }
      return spilledAppend(store, blobs, req, spill, signal);
    },
  };
}

// An append whose values are spilled first. Blobs it put that no stored
// event names, its append refused or a put failing part way, are deleted.
// An append that threw may have been written, so what it put is kept.
async function spilledAppend(
  store: LogStore,
  blobs: Blobs,
  req: AppendRequest,
  spill: SpillOptions,
  signal?: AbortSignal,
): Promise<AppendResult> {
  const { blobs: putting, unput } = takingBack(blobs, req.runId);
  let events;
  try {
    events = await spillEvents(putting, req.runId, req.events, spill, signal);
  } catch (error) {
    await unput();
    throw error;
  }
  const appended = await store.append({ ...req, events }, signal);
  if (!appended.ok) await unput();
  return appended;
}

// Whether the event at the head the append expects is the record of the
// run's whole erasure, which is then the run's last.
async function erasedWhole(
  store: LogStore,
  { runId, expectedSeq = 0, events }: AppendRequest,
  signal?: AbortSignal,
): Promise<boolean> {
  if (events.length === 0 || expectedSeq === 0) return false;
  const [head] = await store.read(
    { runId, fromSeq: expectedSeq, limit: 1 },
    signal,
  );
  return (
    head?.kind === "values.erased" &&
    (head.data as { values?: unknown }).values === undefined
  );
}
