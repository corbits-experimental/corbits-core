import { SPILL_OVER_BYTES } from "../blobs/spill.ts";
import {
  deleteRunVerdict,
  eraseRunVerdict,
  type EraseRunFacts,
  type RemoveFacts,
  type Removed,
} from "./erase-verdicts.ts";
import type { EraseOptions } from "./erasure-record.ts";
import type { RunId } from "../shapes/ids.ts";
import { runTask, type LeaseAnswer, type NodeTask } from "./node-task.ts";
import { runIdOf } from "./operate.ts";
import type { RunStates } from "./run-states.ts";
import type { Failure } from "../shapes/misc.ts";
import type { StartNode } from "./start.ts";

export type { Removed } from "./erase-verdicts.ts";

// A node that removes runs names what it keeps of them, which it must drop
// with their content.
export type RemoveNode = StartNode & {
  readonly states: Pick<RunStates, "forget">;
};

export type BlobNode = RemoveNode & {
  readonly ports: Required<Pick<StartNode["ports"], "blobs">>;
};

const failed = (error: Failure): Removed => ({ ok: false, error });

// A removal as `removeRun` is given it: its reads and its verdict.
export type RemoveTask<F> = Pick<NodeTask<F, Removed>, "read" | "verdict">;

// Long enough for the removal, short enough that a node that dies holding
// it does not keep the run from anyone for long.
const REMOVE_LEASE_TTL_MS = 30_000;

// What a removal reads, given the lease's answer: the run's log under a
// held lease, the head of what is left under a retired one (`retiredHead`,
// asked by `deleteRun` alone), nothing when the lease is busy.
async function removeFacts(
  node: StartNode,
  runId: RunId,
  lease: LeaseAnswer,
  retiredHead: boolean,
  signal?: AbortSignal,
): Promise<RemoveFacts> {
  const { logStore } = node.ports;
  if ("held" in lease) {
    const events = await logStore.read({ runId }, signal);
    return { runId, lease, events };
  }
  if (!("retired" in lease) || !retiredHead) {
    return { runId, lease, events: [] };
  }
  const head = await logStore.head({ runId }, signal);
  return { runId, lease, events: [], head };
}

// `task` run on run `value` through the driver, under a lease that keeps
// every executor from writing to what is being removed,
// made the log's by a fencing append before anything is read (`leased`).
// The node forgets the state it kept of the run whatever the outcome: a
// removal that failed or was given up part way may have deleted content
// that state still holds.
export async function removeRun<F>(
  node: RemoveNode,
  value: string,
  task: (runId: RunId) => RemoveTask<F>,
  signal?: AbortSignal,
): Promise<Removed> {
  const id = runIdOf(value);
  if (!id.ok) return id;
  const { runId } = id;
  try {
    const ttlMs = REMOVE_LEASE_TTL_MS;
    // Fenced first: a removal must not race a stale holder's append.
    const run = { runId, ttlMs, fence: true, failed, ...task(runId) };
    return await runTask(node, run, signal);
  } finally {
    node.states.forget(runId);
  }
}

// Erases every value of an ended run and keeps its log: first its inbox
// and blob store closed, the inputs still queued and its blobs with them,
// then the record, `values.erased` with no `values` (`eraseRunVerdict`).
// Every event, with the chain over it, stays, so a signed log still
// verifies.
export function eraseRun(
  node: BlobNode,
  runId: string,
  options: EraseOptions = {},
): Promise<Removed> {
  const { signal, principal } = options;
  const over = node.spill?.over ?? SPILL_OVER_BYTES;
  const by = principal === undefined ? {} : { principal };
  const task = (id: RunId): RemoveTask<EraseRunFacts> => ({
    read: async (lease) => ({
      ...(await removeFacts(node, id, lease, false, signal)),
      over,
      ...by,
    }),
    verdict: eraseRunVerdict,
  });
  return removeRun(node, runId, task, signal);
}

// Removes an ended run: its lease
// retired first, so its id starts no run again (a run id is used once) and
// a delete that dies half way leaves a run nobody can append to, which the
// next call finishes; then its inbox and blob store closed with their
// content, so a crash before the log goes leaves a log without its
// content, never content without a log. A retire the lease refuses, its
// lease taken over, removes nothing and answers `run-busy`.
export function deleteRun(
  node: RemoveNode,
  runId: string,
  signal?: AbortSignal,
): Promise<Removed> {
  const task = (id: RunId): RemoveTask<RemoveFacts> => ({
    read: (lease) => removeFacts(node, id, lease, true, signal),
    verdict: deleteRunVerdict,
  });
  return removeRun(node, runId, task, signal);
}
