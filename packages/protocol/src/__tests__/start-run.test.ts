import { expect, test } from "bun:test";
import {
  appendVerdict,
  parseAppendRequest,
  startRun,
  type Event,
  type Inbox,
  type LogStore,
  type Lease,
  type StartDuty,
} from "../index.ts";

// What a start stores and answers is data: conformance/conversations/
// node-start.jsonl, played on a node wired to real stores. What is left
// here needs the time now and a random id.

// Just enough of a log store and a lease for one run: the store answers
// appends through appendVerdict, the lease is free or held by someone else.
function stores(held = false): {
  logStore: LogStore;
  lease: Lease;
  inbox: Inbox;
  log: Event[];
} {
  const log: Event[] = [];
  let current: number | undefined;
  const logStore: LogStore = {
    append: (request) => {
      const parsed = parseAppendRequest(request);
      if (!parsed.ok) throw new Error(parsed.issues.join("; "));
      const req = parsed.value;
      const placed = new Map(log.map((e) => [e.id as string, e.seq]));
      const verdict = appendVerdict({ placed, head: log.length, current }, req);
      if (verdict !== "write") return Promise.resolve(verdict);
      for (const event of req.events) {
        log.push({ ...event, v: 1, seq: log.length + 1 } as Event);
      }
      current = req.lease;
      return Promise.resolve({ ok: true, head: log.length });
    },
    read: () => Promise.resolve([...log]),
    head: () => Promise.resolve(log.length),
    listRuns: () => Promise.resolve({ runIds: [] }),
    delete: () => Promise.resolve(),
  };
  const lease = leaseOf(held);
  // No start reads the inbox.
  const inbox = {} as Inbox;
  return { logStore, lease, inbox, log };
}

// A lease free for whoever asks, or held by someone else.
function leaseOf(held: boolean): Lease {
  let granted = 0;
  return {
    acquire: () => {
      if (held) {
        return Promise.resolve({ ok: false, heldBy: "x" });
      }
      granted += 1;
      return Promise.resolve({
        ok: true,
        lease: granted,
        expiresAt: "2026-11-24T10:00:01.000Z",
      });
    },
    renew: () => Promise.resolve({ ok: false, error: "LeaseLost" }),
    release: () => Promise.resolve({ ok: true }),
    abandoned: () => Promise.resolve([]),
    // Starting a run never asks who holds it.
    holder: () => Promise.reject(new Error("unused")),
    listen: () => Promise.reject(new Error("unused")),
  };
}

const duty: StartDuty = {
  runId: "run-1",
  directorRef: "p",
  trigger: { type: "manual", payload: null },
};

test("a StartNode given no clock and no ids stamps at with the time now and mints the event's id as a UUID [run.start.node.stamps]", async () => {
  const { log, ...ports } = stores();
  const from = Date.now();
  expect(await startRun({ ports, executorId: "hub" }, duty)).toBe("started");
  const [started] = log;
  expect(started?.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  );
  const at = Date.parse(started?.at ?? "");
  expect(at).toBeGreaterThanOrEqual(from);
  expect(at).toBeLessThanOrEqual(Date.now());
  expect(new Date(at).toISOString()).toBe(started?.at ?? "");
});
