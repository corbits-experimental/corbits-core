import type { Event } from "../../internal/events/schema.ts";
import type { RunId } from "../../internal/shapes/ids.ts";
import {
  appendVerdict,
  parseAppendRequest,
  type LogStore,
} from "../../internal/ports/log-store.ts";

// Just enough of a log store for the decorator: appends answered through
// appendVerdict, every event kept as given.
export function memoryStore(): LogStore {
  const logs = new Map<RunId, Event[]>();
  let current: number | undefined;
  return {
    append: (request) => {
      const parsed = parseAppendRequest(request);
      if (!parsed.ok) return Promise.reject(new Error(parsed.issues[0]));
      const req = parsed.value;
      const log = logs.get(req.runId) ?? [];
      const placed = new Map(log.map((e) => [e.id as string, e.seq]));
      const verdict = appendVerdict({ placed, head: log.length, current }, req);
      if (verdict !== "write") return Promise.resolve(verdict);
      for (const event of req.events) {
        log.push({ ...event, v: 1, seq: log.length + 1 } as Event);
      }
      logs.set(req.runId, log);
      current = req.lease;
      return Promise.resolve({ ok: true, head: log.length });
    },
    read: ({ runId, fromSeq = 1, limit = Infinity }) =>
      Promise.resolve(
        (logs.get(runId) ?? []).slice(fromSeq - 1, fromSeq - 1 + limit),
      ),
    head: ({ runId }) => Promise.resolve(logs.get(runId)?.length ?? 0),
    listRuns: () => Promise.resolve({ runIds: [...logs.keys()] }),
    delete: ({ runId }) => {
      logs.delete(runId);
      return Promise.resolve();
    },
  };
}
