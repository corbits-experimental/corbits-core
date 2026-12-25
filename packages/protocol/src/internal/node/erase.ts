import { spillsOver } from "../blobs/spill.ts";
import { QUEUED_READ } from "./erase-in-use.ts";
import {
  deleteRunVerdict,
  eraseRunVerdict,
  eraseUnnamedVerdict,
  type RemoveFacts,
  type Removed,
  type UnnamedFacts,
} from "./erase-verdicts.ts";
import type { EraseOptions } from "./erasure-record.ts";
import type { RunId } from "../shapes/ids.ts";
import { runTask, type Verdict, type LeaseAnswer } from "./node-task.ts";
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
interface Removal<F> {
  read(runId: RunId, lease: LeaseAnswer): Promise<F>;
  verdict(facts: F): Verdict<Removed>;
}

// Long enough for the removal, short enough that a node that dies holding
// it does not keep the run from anyone for long.
const REMOVE_LEASE_TTL_MS = 30_000;

// What a removal reads, given the lease's answer: the run's log under a
// held lease, the head of what is left under a retired one (`retiredHead`,
// asked by `deleteRun` alone), nothing when the lease is busy.
export async function removeFacts(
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

// A removal of run `value` through the driver, under a lease that keeps
// every executor from writing to what is being removed,
// made the log's by a fencing append before anything is read (`leased`).
// The node forgets the state it kept of the run whatever the outcome: a
// removal that failed or was given up part way may have deleted content
// that state still holds.
export async function removeRun<F>(
  node: RemoveNode,
  value: string,
  { read, verdict }: Removal<F>,
  signal?: AbortSignal,
): Promise<Removed> {
  const id = runIdOf(value);
  if (!id.ok) return id;
  const { runId } = id;
  try {
    const ttlMs = REMOVE_LEASE_TTL_MS;
    // Fenced first: a removal must not race a stale holder's append.
    const run = { runId, ttlMs, fence: true, failed, verdict };
    return await runTask(
      node,
      { ...run, read: (lease) => read(runId, lease) },
      signal,
    );
  } finally {
    node.states.forget(runId);
  }
}

// What an erasure's facts say of its node and of who ordered it.
export const ordered = (
  node: BlobNode,
  { principal }: EraseOptions,
): { over: number; principal?: string } => ({
  over: spillsOver(node.spill),
  ...(principal === undefined ? {} : { principal }),
});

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
  const { signal } = options;
  const by = ordered(node, options);
  const read = async (id: RunId, lease: LeaseAnswer) => ({
    ...(await removeFacts(node, id, lease, false, signal)),
    ...by,
  });
  return removeRun(node, runId, { read, verdict: eraseRunVerdict }, signal);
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
  const read = (id: RunId, lease: LeaseAnswer) =>
    removeFacts(node, id, lease, true, signal);
  return removeRun(node, runId, { read, verdict: deleteRunVerdict }, signal);
}

// What `eraseUnnamed` reads under a held lease, which the driver has
// already made the log's by its fencing append (`leased`), so no holder
// whose lease ran out appends a name between the read and the delete: the
// head, and for a run with a log, the log and its queue.
async function unnamedFacts(
  node: BlobNode,
  runId: RunId,
  lease: LeaseAnswer,
  signal?: AbortSignal,
): Promise<UnnamedFacts> {
  if (!("held" in lease)) return { runId, lease, head: 0 };
  const { logStore, inbox } = node.ports;
  const head = await logStore.head({ runId }, signal);
  if (head === 0) return { runId, lease, head };
  const events = await logStore.read({ runId }, signal);
  const queued = await inbox.pull({ runId, max: QUEUED_READ }, signal);
  return { runId, lease, head, events, queued };
}

// Deletes every blob of a run that neither its log nor an input queued for
// it names: bytes put for a
// start or an input that never came, which no erasure of values can name.
// Through one `blobs.delete` with `except`, which a store that does not
// know `except` refuses, deleting nothing, rather than deleting
// everything. A put still streaming is no blob until its bytes end and is
// untouched; one that ended and is not yet named goes: no clock tells it
// from one abandoned.
export function eraseUnnamed(
  node: BlobNode,
  runId: string,
  signal?: AbortSignal,
): Promise<Removed> {
  const read = (id: RunId, lease: LeaseAnswer) =>
    unnamedFacts(node, id, lease, signal);
  return removeRun(node, runId, { read, verdict: eraseUnnamedVerdict }, signal);
}
