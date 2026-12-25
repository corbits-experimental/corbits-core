import { DeleteShapeError } from "../blobs/deleting.ts";
import { FORMAT } from "../events/envelope.ts";
import type { NewEvent } from "../events/schema.ts";
import { randomId, systemClock } from "../ambient.ts";
import type { RunId } from "../shapes/ids.ts";
import {
  leased,
  type Release,
  type LeaseAnswer,
  type LeaseTask,
  type TaskNode,
} from "./leased.ts";
import { refuse, type Failure } from "../shapes/misc.ts";

// A node task split in two: a pure verdict over facts it is handed, and
// this driver, the one place that calls the stores for it. The driver
// acquires the run's lease, reads, asks the verdict, appends at most once,
// reconciles and releases. The verdict calls no port, clock or id minter,
// so what it decides is pinned as rows (conformance/verdicts/*.jsonl).

export type { LeaseAnswer } from "./leased.ts";

// An event a verdict appends, before the node stamps it: the driver adds
// the envelope (id, time, actor), which a pure verdict cannot mint. An
// event that already has its envelope, minted before the task began, is
// appended as it is.
export type Draft = Pick<NewEvent, "kind" | "data"> | NewEvent;

// A store call a verdict asks for, before its append (`before`) or once
// its append, if any, is in (`reconcile`), made in the order given. Each is
// named after the port call it becomes.
export type Reconcile =
  | { readonly op: "lease.retire" }
  | {
      readonly op: "blobs.delete";
      readonly ids?: readonly string[];
      readonly except?: readonly string[];
    }
  | { readonly op: "inbox.delete" }
  | { readonly op: "inbox.close" }
  | { readonly op: "blobs.close" }
  | { readonly op: "logStore.delete" };

// What a task comes to: `answer` once every call below has been made;
// `before`, the calls made ahead of the append, a refused one stopping the
// task there (an erasure closes the run's inbox and blobs before it
// records); `append` at `expectedSeq`, answered `refused` instead when the store
// refuses it (`conflict` when it refuses it for a head that moved), and
// then nothing is reconciled. `release` says whether the lease goes back
// unfinished, the run left for an executor to take up: `if-logged` when
// the run has a log once the append is answered, its own or one found.
// Without it the lease is released plainly.
export interface Verdict<A> {
  readonly answer: A;
  readonly before?: readonly Reconcile[];
  readonly append?: {
    readonly expectedSeq: number;
    readonly events: readonly Draft[];
    readonly refused: A;
    readonly conflict?: A;
  };
  readonly reconcile?: readonly Reconcile[];
  readonly release?: { readonly unfinished: boolean | "if-logged" };
}

// A task as the driver runs it: the reads it needs given the lease's
// answer, the verdict over what they found, and what it answers when a
// store refuses a reconciling call with a Failure rather than throwing (a
// blob store that does not know a delete's shape). `fence`: the task
// removes what a stale holder could still name, so its acquire fences the
// log before the read (`leased`).
export interface NodeTask<F, A> extends LeaseTask {
  read(lease: LeaseAnswer): Promise<F>;
  verdict(facts: F): Verdict<A>;
  failed(failure: Failure): A;
}

export function runTask<F, A>(
  node: TaskNode,
  task: NodeTask<F, A>,
  signal?: AbortSignal,
): Promise<A> {
  return leased(
    node,
    task,
    (answer, release) => judged(node, task, answer, release, signal),
    signal,
  );
}

// The task under the lease's answer: read, judged, and what the verdict asks
// for made in order, the first call refused ending it.
async function judged<F, A>(
  node: TaskNode,
  task: NodeTask<F, A>,
  answer: LeaseAnswer,
  release: Release,
  signal?: AbortSignal,
): Promise<A> {
  const { runId } = task;
  const verdict = task.verdict(await task.read(answer));
  const held = "held" in answer ? answer.held : 0;
  const { append, before = [], reconcile: after = [] } = verdict;
  const { unfinished } = verdict.release ?? {};
  // Until the append is answered the run may have no log.
  if (unfinished !== undefined) release.unfinished = unfinished === true;
  const stopped = await reconcile(node, runId, held, before, signal);
  if (stopped !== undefined) return task.failed(stopped);
  if (append !== undefined) {
    const wrote = await write(node, runId, held, append, signal);
    if (unfinished === "if-logged") release.unfinished = wrote !== "refused";
    if (wrote === "conflict") return append.conflict ?? append.refused;
    if (wrote === "refused") return append.refused;
  }
  const failure = await reconcile(node, runId, held, after, signal);
  return failure === undefined ? verdict.answer : task.failed(failure);
}

// The verdict's append, made under the lease: `conflict` when the log is not
// at the seq it expects, `refused` when the lease was lost.
async function write<A>(
  node: TaskNode,
  runId: RunId,
  lease: number,
  append: NonNullable<Verdict<A>["append"]>,
  signal?: AbortSignal,
): Promise<"written" | "conflict" | "refused"> {
  const { expectedSeq } = append;
  const events = stamped(node, runId, lease, append.events);
  const appended = await node.ports.logStore.append(
    { runId, expectedSeq, lease, events },
    signal,
  );
  if (appended.ok) return "written";
  return appended.error === "SequenceConflict" ? "conflict" : "refused";
}

function stamped(
  node: TaskNode,
  runId: RunId,
  lease: number,
  drafts: readonly Draft[],
): NewEvent[] {
  const actor = { executorId: node.executorId, lease };
  return drafts.map((draft) => {
    if ("id" in draft) return draft;
    const id = (node.ids ?? randomId)();
    const at = (node.clock ?? systemClock)().toISOString();
    return { v: FORMAT, runId, id, at, actor, ...draft } as NewEvent;
  });
}

// Each call made in turn, since order is the point (content before the
// log it belongs to); the first refused stops the rest.
async function reconcile(
  node: TaskNode,
  runId: RunId,
  lease: number,
  calls: readonly Reconcile[],
  signal?: AbortSignal,
): Promise<Failure | undefined> {
  const [call, ...rest] = calls;
  if (call === undefined) return undefined;
  const failure = await one(node, runId, lease, call, signal);
  if (failure !== undefined) return failure;
  return reconcile(node, runId, lease, rest, signal);
}

async function one(
  node: TaskNode,
  runId: RunId,
  lease: number,
  call: Reconcile,
  signal?: AbortSignal,
): Promise<Failure | undefined> {
  const { inbox, logStore, blobs } = node.ports;
  switch (call.op) {
    case "lease.retire":
      return retire(node, runId, lease);
    case "inbox.delete":
      await inbox.delete({ runId }, signal);
      return undefined;
    case "inbox.close":
      await inbox.close({ runId }, signal);
      return undefined;
    case "blobs.close":
      await blobs?.close({ runId }, signal);
      return undefined;
    case "logStore.delete":
      await logStore.delete({ runId }, signal);
      return undefined;
    case "blobs.delete":
      return deleteBlobs(node, runId, call, signal);
  }
}

// Not under `signal`: once a delete has begun, its id is retired. A lease
// that ran out and was taken over retires nothing (`LeaseLost`): someone
// else holds the run, so nothing of it is removed.
async function retire(
  node: TaskNode,
  runId: RunId,
  lease: number,
): Promise<Failure | undefined> {
  const retired = await node.ports.lease.release({
    runId,
    lease,
    retire: true,
  });
  if (retired.ok) return undefined;
  return refuse("run-busy", `run ${runId} is held by another executor`).error;
}

async function deleteBlobs(
  node: TaskNode,
  runId: RunId,
  call: Extract<Reconcile, { op: "blobs.delete" }>,
  signal?: AbortSignal,
): Promise<Failure | undefined> {
  const { blobs } = node.ports;
  const { ids, except } = call;
  if (except === undefined) {
    const which = ids === undefined ? {} : { ids: [...ids] };
    await blobs?.delete({ runId, ...which }, signal);
    return undefined;
  }
  try {
    await blobs?.delete({ runId, except: [...except] }, signal);
    return undefined;
  } catch (error) {
    // A store that does not know `except` deletes nothing and says so.
    if (error instanceof DeleteShapeError) return error.failure;
    throw error;
  }
}
