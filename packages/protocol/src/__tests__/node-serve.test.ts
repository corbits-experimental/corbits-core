import { expect, test } from "bun:test";
import type { RunId } from "../index.ts";
import {
  runState,
  serveDuties,
  type DutyNode,
  type PushRequest,
  type RunState,
  type StartDuty,
} from "../index.ts";
import {
  childId,
  childRun,
  duties,
  parentEnded,
  parentId,
  run,
  spawned,
  started,
} from "./duty-runs.ts";

// Starting a child, reporting its end and passing a cancel down are node
// conversations (conformance/conversations/node-duties.jsonl); what is left
// pins serveDuties' calls on a node that reads states itself.

const none = (): Promise<void> => Promise.resolve();
// This node reads states and starts runs itself, so its stores go unused.
const unused = (): never => {
  throw new Error("unused");
};

const UNUSED_LOG = {
  append: unused,
  read: unused,
  head: unused,
  listRuns: unused,
  delete: unused,
};
const UNUSED_LEASE = {
  acquire: unused,
  renew: unused,
  release: unused,
  abandoned: unused,
  holder: unused,
  listen: unused,
};

// A node that records what serveDuties asks of it.
function recording(states: Map<RunId, RunState>): DutyNode & {
  starts: StartDuty[];
  pushed: PushRequest[];
  calls: unknown[][];
} {
  const starts: StartDuty[] = [];
  const pushed: PushRequest[] = [];
  const calls: unknown[][] = [];
  return {
    starts,
    pushed,
    calls,
    executorId: "hub",
    ports: {
      logStore: UNUSED_LOG,
      lease: UNUSED_LEASE,
      inbox: {
        push: (req) => {
          pushed.push(req);
          calls.push(["push", req]);
          return Promise.resolve({ ok: true });
        },
        pull: () => Promise.resolve([]),
        ack: (req) => {
          calls.push(["ack", req]);
          return none();
        },
        waiting: unused,
        listen: unused,
        delete: unused,
        close: unused,
      },
    },
    state: (runId) => Promise.resolve(states.get(runId) ?? runState.init()),
    start: (duty) => {
      starts.push(duty);
      return none();
    },
  };
}

const live = new AbortController().signal;

// A live run's timer, owed as an input that replaces any earlier firing.
const at = "2026-11-24T10:01:00.000Z";
const timerSet: [string, unknown] = ["timer.set", { timerId: "t", at }];
const fires = {
  kind: "input.timer",
  data: { inputId: "_timer-t", timerId: "t" },
} as const;
const acks = (runId: RunId): unknown[] => [
  "ack",
  { runId, inputIds: ["_timer-t"] },
];

test("serveDuties acks the input id of a push that replaces and then pushes { runId, input, notBefore } to the inbox, and acks the input id of an AckDuty [child.serve.push]", async () => {
  const node = recording(new Map());
  await serveDuties(run(parentId, started(), timerSet), node, live);
  const push = ["push", { runId: parentId, input: fires, notBefore: at }];
  expect(node.calls).toEqual([acks(parentId), push]);
  const taken = recording(new Map());
  await serveDuties(run(parentId, started(), timerSet, parentEnded), taken);
  expect(taken.calls).toEqual([acks(parentId)]);
});

test("serveDuties given now leaves unpushed a row whose notBefore has not passed, and pushes one whose notBefore has passed as due, with no notBefore [child.serve.now]", async () => {
  const node = recording(new Map());
  const timed = run(parentId, started(), timerSet);
  await serveDuties(timed, node, live, new Date(Date.parse(at) - 1));
  expect(node.calls).toEqual([]);
  await serveDuties(timed, node, live, new Date(at));
  expect(node.pushed).toEqual([{ runId: parentId, input: fires }]);
});

test("serveDuties reads the state of each run nodeDuties looks up, calls node.start(duty, signal) for a StartDuty, then serves the duties of the run it started [child.serve.order]", async () => {
  const states = new Map<RunId, RunState>();
  const base = recording(states);
  const parent = run(parentId, started(), spawned);
  const node: DutyNode = {
    ...base,
    state: (runId) => {
      base.calls.push(["state", runId]);
      return Promise.resolve(states.get(runId) ?? runState.init());
    },
    start: (duty, signal) => {
      base.calls.push(["start", duty, signal]);
      states.set(childId, childRun(timerSet));
      states.set(parentId, parent);
      return none();
    },
  };
  await serveDuties(parent, node, live);
  const start = ["start", duties(parent).start[0], live];
  const read = ["state", childId];
  expect(base.calls.slice(0, 4)).toEqual([
    read,
    start,
    read,
    ["state", parentId],
  ]);
  expect(base.calls.slice(4, 6)).toEqual([
    acks(childId),
    ["push", { runId: childId, input: fires, notBefore: at }],
  ]);
});

test("a duty push the run's closed inbox refuses run-closed is done: serveDuties answers, reading no state and pushing nothing more [input.push.duties-closed]", async () => {
  const base = recording(new Map());
  const timed = run(parentId, started(), timerSet);
  const node: DutyNode = {
    ...base,
    ports: {
      ...base.ports,
      inbox: {
        ...base.ports.inbox,
        push: (req) => {
          base.calls.push(["push", req]);
          return Promise.resolve({
            ok: false,
            error: { code: "run-closed", message: "closed" },
          });
        },
      },
    },
    state: (runId) => {
      base.calls.push(["state", runId]);
      return Promise.resolve(timed);
    },
  };
  await serveDuties(timed, node, live);
  const push = ["push", { runId: parentId, input: fires, notBefore: at }];
  expect(base.calls).toEqual([acks(parentId), push]);
});
