import { handOffStart } from "../blobs/bytes.ts";
import { spillOne, takingBack, type SpillOptions } from "../blobs/spill.ts";
import { randomId, systemClock } from "../ambient.ts";
import type { Clock } from "../clock.ts";
import type { DecisionData } from "../events/decisions.ts";
import { FORMAT } from "../events/envelope.ts";
import type { NewEvent } from "../events/schema.ts";
import type { ExecutorId, RunId } from "../shapes/ids.ts";
import { runTask, type LeaseAnswer, type Verdict } from "./node-task.ts";
import type { Ports } from "../ports/ports.ts";

// What a node starts runs with: its stores, its own id (the actor on
// `run.started`, under the lease it takes for it), how it stamps the time
// and mints the event id, how long that lease lasts, and the blob store its
// trigger's payload goes to when large (§3.7). A node that seals its logs
// does so in its log store (`withIntegrity`, §2.4), so `run.started` is
// sealed as every other event is. Shaped like `ExecutorOptions`, so an
// executor's options start runs as they stand.
export interface StartNode {
  readonly ports: Pick<Ports, "logStore" | "lease" | "inbox"> &
    Partial<Pick<Ports, "blobs">>;
  readonly executorId: ExecutorId;
  readonly clock?: Clock;
  readonly ids?: () => string;
  readonly leaseTtlMs?: number;
  readonly spill?: SpillOptions;
}

// A run a node must start: a spawned child, or a run a caller asked for.
// Everything but `runId` is what its `run.started` records.
export type StartDuty = DecisionData<"run.started"> & { runId: RunId };

// `exists`: the run already has a log. `busy`: someone holds its lease or
// has fenced the log with a newer lease, so it is being started or run.
// `deleted`: the run was deleted, and a run id is used once (§2.2).
// `too-large`: its `run.started` would be over the size an event may be
// (§2.2), and nothing was written; `blob-not-held`: it names bytes the run
// does not hold (§3.7).
export type StartResult =
  "started" | "exists" | "busy" | "deleted" | "too-large" | "blob-not-held";

// A run's first events, made under its lease once whether the run has a
// log (`fresh` when it has none) is known, so a start that is refused keeps
// nothing (no blob) for the run; or the start's answer without them.
export type FirstEvents = (
  lease: number,
  fresh: boolean,
) => Promise<NewEvent[] | "too-large" | "blob-not-held">;

// Long enough for one append, short enough that a node that dies holding it
// does not keep the run's next executor waiting.
export const START_LEASE_TTL_MS = 5_000;

// What a run's first append decides on: the lease's answer, whether the run
// had a log when the node looked (`fresh`: none), and the events made for
// it under the lease, or why none could be.
export interface FirstFacts {
  readonly lease: LeaseAnswer;
  readonly fresh: boolean;
  readonly first?: readonly NewEvent[] | "too-large" | "blob-not-held";
}

// A run's first append: `events` at `expectedSeq: 0`
// under the run's lease, then released unfinished whenever the run has a
// log: once the events are in, the run is an executor's to take up, which
// `lease.abandoned` tells it; and a start that finds a log
// may have taken the lease a moment after another start released it
// unfinished and before any executor claimed it, so it must hand the run
// back as it found it. No fencing append first: a `SequenceConflict`
// already says the run exists. `startRun` answers `exists` for a run that
// has a log before it makes anything (`refuseLogged`); `forkRun` sends its
// append and lets the store say so.
export function firstVerdict(
  facts: FirstFacts,
  refuseLogged: boolean,
): Verdict<StartResult> {
  const { lease, fresh, first } = facts;
  if ("busy" in lease) return { answer: "busy" };
  if ("retired" in lease) return { answer: "deleted" };
  if (refuseLogged && !fresh) {
    return { answer: "exists", release: { unfinished: true } };
  }
  if (first === undefined) return { answer: "busy" };
  if (typeof first === "string") {
    return { answer: first, release: { unfinished: false } };
  }
  return {
    answer: "started",
    append: {
      expectedSeq: 0,
      events: first,
      refused: "busy",
      conflict: "exists",
    },
    release: { unfinished: "if-logged" },
  };
}

// Runs a first append through the driver: the head read, then `events`
// made only when the verdict will append them.
export function appendFirst(
  node: StartNode,
  runId: RunId,
  events: FirstEvents,
  refuseLogged: boolean,
  signal?: AbortSignal,
): Promise<StartResult> {
  const read = async (lease: LeaseAnswer): Promise<FirstFacts> => {
    if (!("held" in lease)) return { lease, fresh: false };
    const fresh = (await node.ports.logStore.head({ runId }, signal)) === 0;
    if (refuseLogged && !fresh) return { lease, fresh };
    return { lease, fresh, first: await events(lease.held, fresh) };
  };
  return runTask(
    node,
    {
      runId,
      ttlMs: node.leaseTtlMs ?? START_LEASE_TTL_MS,
      read,
      verdict: (facts) => firstVerdict(facts, refuseLogged),
      // A first append reconciles nothing.
      failed: () => "busy",
    },
    signal,
  );
}

// The one event a node appends to a run: `run.started`
// alone, its large payload in the node's blobs (§3.7). A child's brings
// copies of the bytes its input names from its parent, under names of its
// own. What it owes is the node's duty after it (`serveDuties`).
// The executor that first holds the run resolves the director.
export async function startRun(
  node: StartNode,
  duty: StartDuty,
  signal?: AbortSignal,
): Promise<StartResult> {
  const { executorId } = node;
  const at = (node.clock ?? systemClock)().toISOString();
  const id = (node.ids ?? randomId)();
  const { runId, ...data } = duty;
  const given = { kind: "run.started", data };
  const { blobs } = node.ports;
  const puts = blobs && takingBack(blobs, runId);
  const ports = { ...node.ports, ...(puts ? { blobs: puts.blobs } : {}) };
  const spilling = { ...node, ports };
  const first: FirstEvents = async (lease) => {
    const draft = await handOffStart(ports.blobs, runId, given, signal);
    const spilled = await spillOne(spilling, runId, draft, undefined, signal);
    if ("code" in spilled) return spilled.code;
    return [
      { v: FORMAT, runId, id, at, actor: { executorId, lease }, ...spilled },
    ] as NewEvent[];
  };
  const result = await appendFirst(node, runId, first, true, signal);
  // A start that is refused keeps nothing for the run.
  if (result !== "started") await puts?.unput();
  return result;
}
