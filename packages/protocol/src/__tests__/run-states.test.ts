import { expect, test } from "bun:test";
import {
  runState,
  runStates,
  type Event,
  type LogReader,
  type RunStates,
} from "../index.ts";
import { log } from "./transitions.ts";

const runId = "run-states";

const started: [string, unknown] = [
  "run.started",
  { directorRef: "p", trigger: { type: "manual", payload: null } },
];
const opened = (gateId: string): [string, unknown] => [
  "gate.opened",
  { gateId, type: "approval" },
];

// A log whose reads wait until released, each serving the events as they
// were when it was asked, as a read under way when content is erased does.
function heldLog(events: Event[]): LogReader & {
  events: Event[];
  release: () => void;
} {
  const held: (() => void)[] = [];
  const reader = {
    events,
    // The read asked last is answered first.
    release: () =>
      held
        .splice(0)
        .toReversed()
        .forEach((go) => go()),
    head: () => Promise.resolve(reader.events.length),
    read: ({ fromSeq = 1 }: { fromSeq?: number }) => {
      const served = reader.events.slice(fromSeq - 1);
      return new Promise<Event[]>((resolve) => {
        held.push(() => resolve(served));
      });
    },
    listRuns: () => Promise.resolve({ runIds: [runId] }),
  };
  return reader;
}

// The log of each run in memory, recording each read asked of it as
// `<runId>@<fromSeq>`; `live` are the runs it lists as live.
function memoryLog(
  of: (runId: string) => Event[],
  live: string[] = [],
): LogReader & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    head: ({ runId: id }) => Promise.resolve(of(id).length),
    read: ({ runId: id, fromSeq = 1 }) => {
      reads.push(`${id}@${String(fromSeq)}`);
      return Promise.resolve(of(id).slice(fromSeq - 1));
    },
    listRuns: ({ live: asked }) =>
      Promise.resolve({ runIds: asked ? live : [...live, "ended"] }),
  };
}

// Reads the state of each run, one after the other.
const readEach = (states: RunStates, ids: string[]): Promise<unknown> =>
  ids.reduce<Promise<unknown>>(
    (read, id) => read.then(() => states.state(id)),
    Promise.resolve(),
  );

const spawned = (childRunId: string): [string, unknown] => [
  "child.spawned",
  { childRunId, directorRef: "c", input: { ref: "text:x" } },
];

test("`forget` drops the state kept of a run, and a read of the run under way when it is forgotten answers its caller and keeps nothing [view.states.forget][view.states.forget.in-flight]", async () => {
  const before = log(runId, started, opened("secret"));
  const erased = log(runId, started, opened("erased"));
  const reader = heldLog(before);
  const states = runStates(reader);
  const inFlight = states.state(runId);
  await Bun.sleep(0);
  reader.events = erased;
  states.forget(runId);
  reader.release();
  expect(await inFlight).toEqual(runState.fold(before));
  const later = states.state(runId);
  await Bun.sleep(0);
  reader.release();
  expect(await later).toEqual(runState.fold(erased));
});

test("`state` is `readState` from the state kept of the run, and of two reads that overlap it keeps the one with the furthest head, though the other answers later [view.states.state]", async () => {
  const reader = heldLog(log(runId, started));
  const states = runStates(reader);
  const slow = states.state(runId);
  await Bun.sleep(0);
  reader.events = log(runId, started, opened("g1"));
  const fast = states.state(runId);
  await Bun.sleep(0);
  reader.release();
  expect((await slow).head).toBe(1);
  expect((await fast).head).toBe(2);
  // Nothing is past the state kept, so it is answered itself, with no read.
  const later = states.state(runId);
  await Bun.sleep(0);
  reader.release();
  expect(await later).toBe(await fast);
});

test("`live` is the state of every run the store lists as live [view.states.live]", async () => {
  const logs: Record<string, Event[]> = {
    a: log("a", started),
    b: log("b", started, opened("g1")),
  };
  const states = runStates(memoryLog((id) => logs[id] ?? [], ["a", "b"]));
  expect(await states.live()).toEqual([
    runState.fold(logs["a"] ?? []),
    runState.fold(logs["b"] ?? []),
  ]);
});

test("`tree` is the run and every descendant its parent does not yet see ended, each run before its children and the children in the order spawned [view.states.tree][view.order.spawned.readers]", async () => {
  const end = { status: "completed" };
  const ended = { inputId: "_child-done", childRunId: "done", end };
  const logs: Record<string, Event[]> = {
    root: log("root", started, spawned("done"), spawned("b"), spawned("2"), [
      "input.childEnded",
      ended,
    ]),
    b: log("b", started, spawned("below")),
    "2": log("2", started),
    below: log("below", started),
  };
  const reader = memoryLog((id) => logs[id] ?? []);
  const states = runStates(reader);
  const tree = await states.tree(await states.state("root"));
  expect(tree.map((run) => run.status.runId)).toEqual([
    "root",
    "b",
    "below",
    "2",
  ]);
  expect(reader.reads).not.toContain("done@1");
});

test("`RunStates` keeps up to `cap` runs and drops the least recently read past it, whose next read folds its log from the start [view.states.cap]", async () => {
  const reader = memoryLog((id) => log(id, started));
  const states = runStates(reader, 2);
  await readEach(states, ["a", "b", "a", "c", "a", "b"]);
  expect(reader.reads).toEqual(["a@1", "b@1", "c@1", "b@1"]);
});

test("`cap` is 10 000 unless given: of 10 001 runs read, the first is dropped and the second kept [view.states.cap.default]", async () => {
  const reader = memoryLog((id) => log(id, started));
  const states = runStates(reader);
  const ids = Array.from({ length: 10_001 }, (_, n) => `run-${String(n)}`);
  await readEach(states, ids);
  reader.reads.length = 0;
  await states.state("run-1");
  await states.state("run-0");
  expect(reader.reads).toEqual(["run-0@1"]);
});
