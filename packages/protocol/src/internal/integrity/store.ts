import {
  parseAppendRequest,
  type AppendRequest,
  type AppendResult,
  type LogStore,
} from "../ports/log-store.ts";
import type { IntegrityScheme } from "./scheme.ts";

export interface IntegrityOptions {
  // What the node seals every event with.
  readonly scheme: IntegrityScheme;
}

// The node's door to its log store. Every batch is
// sealed here, after the event at `expectedSeq`, so a writer holds no key
// and computes no link, and every event the store holds was sealed by this
// node for the run it is in. A batch in which an event carries `prev` or
// `proof` is `ChainBroken`: only the node links and proves. The store under
// it keeps what it is given and never reads it, so any store takes this in
// front.
export function withIntegrity(
  store: LogStore,
  options: IntegrityOptions,
): LogStore {
  const { scheme } = options;
  return {
    ...store,
    append: async (req, signal) => {
      const parsed = parseAppendRequest(req);
      // The store refuses a malformed append in its own words, and a
      // fencing append carries nothing to seal.
      if (!parsed.ok || req.events.length === 0) {
        return store.append(req, signal);
      }
      const { runId, expectedSeq = 0, events } = parsed.value;
      if (events.some((e) => e.prev !== undefined || e.proof !== undefined)) {
        return { ok: false, error: "ChainBroken" };
      }
      // The event at `expectedSeq` never changes once written, so reading
      // it apart from the append is safe, and a retry is sealed after the
      // same head its first attempt was.
      const [head] =
        expectedSeq === 0
          ? []
          : await store.read({ runId, fromSeq: expectedSeq, limit: 1 }, signal);
      if (expectedSeq > 0 && head === undefined) {
        return behind(store, req, signal);
      }
      const sealed = await scheme.seal(head, events, signal);
      return store.append({ ...req, events: sealed }, signal);
    },
  };
}

// The answer to an append whose head was not in the log when it was read.
// Its events are never handed to the store, since another writer may have
// put the head there since and the store would then take events sealed
// after a head they do not follow. The store still says first whether the
// lease is lost, through a fencing append, which checks only the lease (and
// registers it, as the writer's own next append would); otherwise the head
// was behind `expectedSeq`, so no event of the append can be in place and
// the store would have answered SequenceConflict.
async function behind(
  store: LogStore,
  req: AppendRequest,
  signal: AbortSignal | undefined,
): Promise<AppendResult> {
  const { runId, lease } = req;
  const fenced = await store.append({ runId, lease, events: [] }, signal);
  return fenced.ok ? { ok: false, error: "SequenceConflict" } : fenced;
}
