// A node settling a run whose work no executor took within its bound
// writes the golden logs that pin it.

import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  readState,
  settleUnserved,
  type Event,
  type NewEvent,
  type NewInput,
  type RunId,
} from "@corbits-experimental/core-protocol";
import { goldenLogs } from "@corbits-experimental/core-protocol/conformance";

// The stores of a run on one clock the test moves, and the node over them
// that mints the ids `ids` names, in order.
function world(start: string) {
  let now = Date.parse(start);
  const clock = (): Date => new Date(now);
  const ports = {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory({ clock }),
    inbox: createInboxMemory({ clock }),
  };
  const at = (time: string): void => {
    now = Date.parse(time);
  };
  const node = (ids: readonly string[]) => {
    const minted = [...ids];
    return {
      ports,
      executorId: "hub",
      clock,
      ids: (): string => minted.shift() ?? "",
    };
  };
  return { ports, at, node };
}

const bare = ({ seq: _seq, ...event }: Event): NewEvent => event as NewEvent;

// Appends `events` as their writer did, under a lease acquired at the
// first one's time and left as `left` says.
async function written(
  w: ReturnType<typeof world>,
  events: readonly Event[],
  left: { ttlMs: number; unfinished?: boolean; release?: boolean },
): Promise<void> {
  const [first] = events;
  if (first === undefined) return;
  const { runId, actor } = first;
  w.at(first.at);
  const held = await w.ports.lease.acquire({
    runId,
    executorId: actor.executorId,
    ttlMs: left.ttlMs,
  });
  if (!held.ok) throw new Error(`lease on ${runId} is held`);
  const expectedSeq = await w.ports.logStore.head({ runId });
  const appended = await w.ports.logStore.append({
    runId,
    expectedSeq,
    lease: held.lease,
    events: events.map((event) => bare(event)),
  });
  if (!appended.ok) throw new Error(appended.error);
  if (left.release === false) return;
  await w.ports.lease.release({
    runId,
    lease: held.lease,
    unfinished: left.unfinished === true,
  });
}

async function settle(
  w: ReturnType<typeof world>,
  runId: RunId,
  ids: readonly string[],
): Promise<readonly NewEvent[]> {
  const node = w.node(ids);
  const state = await readState(w.ports.logStore, { runId });
  const ended: NewEvent[] = [];
  await settleUnserved(node, state, undefined, (events) => {
    ended.push(...events);
    return Promise.resolve();
  });
  return ended;
}

const golden = (name: string): readonly Event[] => goldenLogs[name] ?? [];

test("work that has waited past the bound with no cancel queued, here a start no executor took, has the node append at the run's head run.failed { code, message }, caused by run.started, which keeps its bound, as golden log start-deadline-exceeded; a millisecond earlier it appends nothing [run.unserved.end.failed]", async () => {
  const log = golden("start-deadline-exceeded");
  const [started, failed] = log as [Event, Event];
  const w = world(started.at);
  await written(w, [started], { ttlMs: 5_000, unfinished: true });
  w.at("2026-11-24T10:00:29.999Z");
  expect(await settle(w, started.runId, ["early"])).toEqual([]);
  w.at(failed.at);
  const [end] = await settle(w, started.runId, [failed.id]);
  expect(end).toMatchObject({ kind: "run.failed", causationId: started.id });
  expect(end?.data).toEqual({
    error: {
      code: "schedule-to-start-exceeded",
      message: `no executor took up run ${started.runId}'s work within 30000 ms`,
    },
  });
  expect(await w.ports.logStore.read({ runId: started.runId })).toEqual([
    ...log,
  ]);
});

test("a node that leaves a run whose work has not waited out its bound releases its lease unfinished, the run still abandoned; once it has failed the run, as golden log unserved-after-start, it releases the lease finished, and the intent in flight stays so in the log [run.unserved.after.release][run.unserved.leaves]", async () => {
  const log = golden("unserved-after-start");
  const [started, resolved, intent, failed] = log as [
    Event,
    Event,
    Event,
    Event,
  ];
  const w = world(started.at);
  await written(w, [started], { ttlMs: 5_000, unfinished: true });
  // Its executor dies holding the intent: its lease runs out unreleased.
  await written(w, [resolved, intent], { ttlMs: 30_000, release: false });
  w.at("2026-11-24T10:01:00.000Z");
  const { lease } = w.ports;
  const { runId } = started;
  expect(await settle(w, runId, ["early"])).toEqual([]);
  expect(await lease.abandoned({ limit: 10 })).toMatchObject([{ runId }]);
  w.at(failed.at);
  await settle(w, runId, [failed.id]);
  expect(await lease.abandoned({ limit: 10 })).toEqual([]);
  expect(await lease.holder({ runId })).toBeUndefined();
  expect(await w.ports.logStore.read({ runId: started.runId })).toEqual([
    ...log,
  ]);
});

test("a cancel no executor took up within the bound ends the run cancelled and refuses the rest, as golden log cancel-unserved [run.unserved.end.cancelled]", async () => {
  const log = golden("cancel-unserved");
  const [started, resolved, cancel, cancelled, refused] = log as [
    Event,
    Event,
    Event,
    Event,
    Event,
  ];
  const { runId } = started;
  const w = world(started.at);
  await written(w, [started], { ttlMs: 5_000, unfinished: true });
  // Its executor resolves the director and goes idle, done with the run.
  await written(w, [resolved], { ttlMs: 30_000 });
  w.at("2026-11-24T10:00:10.000Z");
  const { kind, data } = cancel;
  await w.ports.inbox.push({ runId, input: { kind, data } as NewInput });
  w.at("2026-11-24T10:00:20.000Z");
  const signal: NewInput = {
    kind: "input.signal",
    data: {
      inputId: "hub-signal-1",
      signalName: "note",
      signalId: "signal-note-1",
      payload: null,
    },
  };
  await w.ports.inbox.push({ runId, input: signal });
  w.at("2026-11-24T10:00:39.999Z");
  expect(await settle(w, runId, ["early"])).toEqual([]);
  w.at(cancel.at);
  await settle(w, runId, [cancel.id, cancelled.id, refused.id]);
  expect(await w.ports.logStore.read({ runId })).toEqual([...log]);
  expect(await w.ports.inbox.pull({ runId, max: 10 })).toEqual([]);
});

test("a run whose executor left it idle is no work, and is not ended however long it waits [run.unserved.idle]", async () => {
  const log = golden("cancel-unserved");
  const [started, resolved] = log as [Event, Event];
  const w = world(started.at);
  await written(w, [started], { ttlMs: 5_000, unfinished: true });
  // A worker killed while it lingered idle: its lease runs out unreleased.
  await written(w, [resolved], { ttlMs: 30_000, release: false });
  w.at("2026-11-25T10:00:00.000Z");
  expect(await settle(w, started.runId, ["never"])).toEqual([]);
  expect(await w.ports.logStore.read({ runId: started.runId })).toEqual([
    started,
    resolved,
  ]);
});
