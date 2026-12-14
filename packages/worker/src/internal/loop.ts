import { repeat } from "@corbits-experimental/core-adapter-kit";
import type {
  Executor,
  ExecutorId,
  Failure,
  RunId,
  RunResult,
} from "@corbits-experimental/core-protocol";
import { Refused, type Claim, type Identify } from "./claim.ts";
import { Napper } from "./napper.ts";

// The worker's claim loop: what it claims, runs and drains.

const DRAIN_MS = 30_000;

export interface Loop {
  // The executor, made once `work.identity` has named it.
  readonly executor: (executorId: ExecutorId) => Executor;
  readonly made: () => Executor | undefined;
  readonly identify: Identify;
  readonly claim: Claim;
  readonly concurrency: number;
  readonly claimWaitMs: number;
  readonly backoffMs: number;
  readonly stopping: AbortController;
  readonly active: Map<RunId, Promise<void>>;
  readonly onError: (error: unknown, runId?: RunId) => void;
  // The hub refused the worker: stop claiming, and reject `stopped`.
  readonly refuse: (error: Refused) => void;
}

// A run this worker cannot run, as an error saying why.
function refused(refusal: Failure | undefined): Error {
  const { code = "refused", message = "" } = refusal ?? {};
  return new Error(`refused (${code}): ${message}`);
}

// What a run's cycle came to. No retry by this worker changes a refusal:
// the run is never tried again, and the refusal is reported, as only the
// worker's operator can act on it.
function ran(
  loop: Loop,
  runId: RunId,
  { status, refusal }: RunResult,
  cool: (until?: number) => void,
): void {
  if (status === "refused") {
    cool(Infinity);
    loop.onError(refused(refusal), runId);
  } else if (status !== "done" && status !== "idle") cool();
}

// A call's answer; one the hub refused or could not answer is undefined.
async function answered<T>(
  loop: Loop,
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const { signal } = loop.stopping;
  try {
    return await ask(signal);
  } catch (error) {
    // A call cut short by the worker's own stop says nothing.
    if (signal.aborted) return undefined;
    if (error instanceof Refused) loop.refuse(error);
    else loop.onError(error);
    return undefined;
  }
}

// The executor this worker's token is, asked until the hub answers: the
// id it acquires and appends as. Undefined once stopped.
async function identified(
  loop: Loop,
  napper: Napper,
): Promise<ExecutorId | undefined> {
  if (loop.stopping.signal.aborted) return undefined;
  const identity = await answered(loop, loop.identify);
  if (identity !== undefined) return identity.executorId;
  await napper.nap(loop.backoffMs);
  return identified(loop, napper);
}

// Ask who it is, then claim, run what was claimed (bounded),
// and claim again. A claim the hub held and answered empty is made again at once: the hold was
// the wait. One that failed, or that started nothing without a hold, waits
// out a backoff first. A run busy elsewhere, unresolved, or whose cycle
// threw waits out a backoff before it is tried again; a refused one is not
// tried again. A full worker claims nothing until a run of its ends.
export async function claimLoop(loop: Loop): Promise<void> {
  const napper = new Napper(loop.stopping.signal);
  const executorId = await identified(loop, napper);
  if (executorId !== undefined) await claiming(loop, napper, executorId);
}

// Starts a run's cycle, which cools the run off when it was busy, threw
// or was refused, and wakes the loop when it ends.
function launcher(
  loop: Loop,
  napper: Napper,
  cooling: Map<RunId, number>,
): (executor: Executor, runId: RunId) => void {
  const { stopping, active } = loop;
  return (executor: Executor, runId: RunId): void => {
    const cool = (until = Date.now() + loop.backoffMs): void =>
      void cooling.set(runId, until);
    const work = executor
      .run(runId)
      .then(
        (result) => {
          ran(loop, runId, result, cool);
        },
        (error: unknown) => {
          cool();
          if (!stopping.signal.aborted) loop.onError(error, runId);
        },
      )
      .finally(() => {
        active.delete(runId);
        napper.poke();
      });
    active.set(runId, work);
  };
}

async function claiming(
  loop: Loop,
  napper: Napper,
  executorId: ExecutorId,
): Promise<void> {
  const { stopping, active } = loop;
  const cooling = new Map<RunId, number>();
  const launch = launcher(loop, napper, cooling);
  await repeat(async () => {
    if (stopping.signal.aborted) return "stopped";
    const free = loop.concurrency - active.size;
    if (free <= 0) {
      await napper.nap(Infinity);
      return "continue";
    }
    const answer = await answered(loop, (signal) =>
      loop.claim(free, loop.claimWaitMs, signal),
    );
    const now = Date.now();
    for (const [runId, until] of cooling)
      if (until <= now) cooling.delete(runId);
    const offered = answer?.runIds ?? [];
    const fresh = offered
      .filter((runId) => !active.has(runId) && !cooling.has(runId))
      .slice(0, free);
    if (answer !== undefined) {
      const executor = loop.executor(executorId);
      for (const runId of fresh) launch(executor, runId);
    }
    const held = answer !== undefined && loop.claimWaitMs > 0;
    const rested = held && offered.length === 0;
    if (fresh.length === 0 && !rested) await napper.nap(loop.backoffMs);
    return "continue";
  });
}

// Stops claiming, lets running cycles finish, and cuts off any still
// running after DRAIN_MS, as a crash would.
export async function drain(loop: Loop, looping: Promise<void>): Promise<void> {
  loop.stopping.abort();
  await looping;
  const executor = loop.made();
  const cutoff = setTimeout(() => {
    void executor?.stop();
  }, DRAIN_MS);
  await Promise.allSettled(loop.active.values());
  clearTimeout(cutoff);
  await executor?.stop();
}
