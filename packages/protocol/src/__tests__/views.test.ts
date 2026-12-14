import { expect, test } from "bun:test";
import { readState, runState, type Event, type LogStore } from "../index.ts";
import { log } from "./transitions.ts";

const runId = "run-views";

const started: [string, unknown] = [
  "run.started",
  { directorRef: "p", trigger: { type: "manual", payload: null } },
];
const opened = (gateId: string, type: string): [string, unknown] => [
  "gate.opened",
  { gateId, type },
];
const usage = (input: number, sourceId: string, model?: string) =>
  [
    "usage.recorded",
    {
      usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, thinking: 0 },
      source: model === undefined ? { sourceId } : { sourceId, model },
    },
  ] as [string, unknown];

test("`fold` never changes the state it is given to continue from [view.fold.pure]", () => {
  const events = log(runId, started, opened("g1", "approval"), usage(1, "a"));
  const early = runState.fold(events.slice(0, 1));
  const before = JSON.stringify(early);
  runState.fold(events.slice(1), early);
  expect(JSON.stringify(early)).toBe(before);
});

// A store over a fixed log that counts what it is asked to read.
function store(events: Event[]): LogStore & { reads: number[] } {
  const reads: number[] = [];
  return {
    reads,
    append: () => Promise.reject(new Error("read only")),
    head: () => Promise.resolve(events.length),
    read: ({ fromSeq = 1 }) => {
      reads.push(fromSeq);
      return Promise.resolve(events.slice(fromSeq - 1));
    },
    listRuns: () => Promise.resolve({ runIds: [runId] }),
    delete: () => Promise.resolve(),
  };
}

test("`readState` asks the head, returns `cached` itself when nothing was appended past it and otherwise reads only the events after `cached.head` and folds them onto it, so a node that passes its last state back reads each event once [view.read.at-head][view.read.past-cached][view.read.once]", async () => {
  const events = log(runId, started, opened("g1", "approval"), usage(1, "a"));
  const first = store(events.slice(0, 2));
  const cached = await readState(first, { runId });
  expect(cached.head).toBe(2);
  const later = store(events);
  const state = await readState(later, { runId, cached });
  expect(later.reads).toEqual([3]);
  expect(state).toEqual(runState.fold(events));
  expect(await readState(later, { runId, cached: state })).toBe(state);
  expect(later.reads).toEqual([3]);
});

test("`readState` folds from the start when the head is below `cached.head`: the run was deleted [view.read.deleted]", async () => {
  const events = log(runId, started, opened("g1", "approval"));
  const cached = await readState(store(events), { runId });
  const state = await readState(store([]), { runId, cached });
  expect(state).toEqual(runState.init());
});
