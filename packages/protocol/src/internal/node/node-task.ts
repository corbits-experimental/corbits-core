import { DeleteShapeError } from "../blobs/deleting.ts";
import { FORMAT } from "../events/envelope.ts";
import type { NewEvent } from "../events/schema.ts";
import { randomId, systemClock } from "../ambient.ts";
import type { Clock } from "../clock.ts";
import type { ExecutorId, RunId } from "../shapes/ids.ts";
import type { Ports } from "../ports/ports.ts";
import { refuse, type Failure } from "../shapes/misc.ts";

// A node task split in two: a pure verdict over facts it is handed, and
// this driver, the one place that calls the stores for it. The driver
// acquires the run's lease, reads, asks the verdict, appends at most once,
// reconciles and releases. The verdict calls no port, clock or id minter,
// so what it decides is pinned as rows (conformance/verdicts/*.jsonl).

// What the driver needs of a node: its stores, the id it acts under, and
// how it stamps the time and mints an event id.
export interface TaskNode {
  readonly ports: Pick<Ports, "logStore" | "lease" | "inbox"> &
    Partial<Pick<Ports, "blobs">>;
  readonly executorId: ExecutorId;
  readonly clock?: Clock;
  readonly ids?: () => string;
}

// What the lease answered the driver's acquire: the lease it holds, or
// why it holds none. A verdict decides on it as on any other fact.
export type LeaseAnswer =
  | { readonly held: number }
  | { readonly retired: true }
  | { readonly busy: true };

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
export interface NodeTask<F, A> {
  readonly runId: RunId;
  readonly ttlMs: number;
  readonly fence?: boolean;
  read(lease: LeaseAnswer): Promise<F>;
  verdict(facts: F): Verdict<A>;
  failed(failure: Failure): A;
}

// How the lease goes back once the task is done, set as the task learns it.
type Release = { unfinished?: boolean };

// The one way a node task takes a run's lease: acquire, then, for a task
// that fences, make the held lease the log's with an empty append before
// `body` reads anything, so a holder whose lease ran out can append no
// event (naming a blob, say) between the read and what the task removes.
// The head is asked first, so an id with no log is not fenced into the
// store. A refused fence means a newer lease is the log's: `busy`. The
// lease is released however `body` ends, as `release` says by then.
export async function leased<A>(
  node: TaskNode,
  task: Pick<NodeTask<unknown, A>, "runId" | "ttlMs" | "fence">,
  body: (lease: LeaseAnswer, release: Release) => Promise<A>,
  signal?: AbortSignal,
): Promise<A> {
  const { runId, ttlMs } = task;
  const { executorId } = node;
  const acquired = await node.ports.lease.acquire(
    { runId, executorId, ttlMs },
    signal,
  );
  if (!acquired.ok) {
    return body("retired" in acquired ? { retired: true } : { busy: true }, {});
  }
  const held = acquired.lease;
  const release: Release = {};
  try {
    const fenced =
      task.fence !== true || (await fence(node, runId, held, signal));
    return await body(fenced ? { held } : { busy: true }, release);
  } finally {
    await released(node, runId, held, release);
  }
}

async function fence(
  node: TaskNode,
  runId: RunId,
  lease: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const { logStore } = node.ports;
  if ((await logStore.head({ runId }, signal)) === 0) return true;
  return (await logStore.append({ runId, lease, events: [] }, signal)).ok;
}

export function runTask<F, A>(
  node: TaskNode,
  task: NodeTask<F, A>,
  signal?: AbortSignal,
): Promise<A> {
  const { runId } = task;
  return leased(
    node,
    task,
    async (answer, release) => {
      const verdict = task.verdict(await task.read(answer));
      const held = "held" in answer ? answer.held : 0;
      const { unfinished } = verdict.release ?? {};
      if (typeof unfinished === "boolean") release.unfinished = unfinished;
      // Until the append is answered the run may have no log.
      if (unfinished === "if-logged") release.unfinished = false;
      const first = verdict.before ?? [];
      const stopped = await reconcile(node, runId, held, first, signal);
      if (stopped !== undefined) return task.failed(stopped);
      if (verdict.append !== undefined) {
        const events = stamped(node, runId, held, verdict.append.events);
        const { expectedSeq } = verdict.append;
        const appended = await node.ports.logStore.append(
          { runId, expectedSeq, lease: held, events },
          signal,
        );
        const found = !appended.ok && appended.error === "SequenceConflict";
        if (unfinished === "if-logged") {
          release.unfinished = appended.ok || found;
        }
        if (!appended.ok) return refusedAs(verdict.append, found);
      }
      const calls = verdict.reconcile ?? [];
      const failure = await reconcile(node, runId, held, calls, signal);
      return failure === undefined ? verdict.answer : task.failed(failure);
    },
    signal,
  );
}

const refusedAs = <A>(
  append: NonNullable<Verdict<A>["append"]>,
  found: boolean,
): A => (found ? (append.conflict ?? append.refused) : append.refused);

async function released(
  node: TaskNode,
  runId: RunId,
  lease: number,
  release: Readonly<Release>,
): Promise<void> {
  try {
    // Not under `signal`: a caller that gave up still frees the lease.
    const { unfinished } = release;
    const how = unfinished === undefined ? {} : { unfinished };
    await node.ports.lease.release({ runId, lease, ...how });
  } catch {
    // Releasing is a courtesy; the lease runs out on its own.
  }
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
