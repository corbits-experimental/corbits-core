import {
  filledLog,
  heldAbsent,
  isTerminal,
  moduleFold,
  moduleRefusal,
  notingReads,
  readState,
  runState,
  UnsupportedFormat,
  type AbsentValue,
  type Clock,
  type Director,
  type Executor,
  type ExecutorOptions,
  type ExecutorPorts,
  type Failure,
  type LogReader,
  type Module,
  type RunId,
  type RunResult,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { randomId, systemClock } from "./ambient.ts";
import { BytesCache, cachedReader } from "./bytes.ts";
import { Cycle } from "./cycle.ts";
import type { Linger } from "./inbox.ts";
import { holdLease } from "./lease.ts";
import { fence, RunLog, type LogDeps } from "./run-log.ts";

const DEFAULT_LEASE_TTL_MS = 30_000;

interface Frame {
  readonly options: ExecutorOptions;
  readonly clock: Clock;
  readonly ids: () => string;
  // The log with its blobs' values put back.
  readonly reader: Pick<LogReader, "read" | "head">;
  readonly stop: AbortSignal;
  readonly envelopes: Map<string, string>;
  readonly bytes: BytesCache;
  // The last state of each run this executor drove and did not finish, and
  // the modules it was folded with, so the next cycle reads only what was
  // appended since; an executor that starts cold rebuilds it from the log.
  readonly states: Map<RunId, Kept>;
  // The lease of each run whose release the store did not confirm.
  readonly kept: Map<RunId, number>;
  readonly linger: Linger;
}

interface Kept {
  readonly state: RunState;
  readonly modules: readonly Module[] | undefined;
}

// An open run whose state holds values its blob store does not: the store
// is incomplete, so nothing is decided on it or written to it until they are
// there. One the state does not hold was erased once
// nothing needed it; an ended run decides nothing and reads as it is.
function absentRefusal(runId: RunId, absent: AbsentValue[]): Failure {
  const named = absent.map((a) => `seq ${String(a.seq)} ${a.path} ${a.blob}`);
  const message = `run ${runId} names values its blob store does not hold: ${named.join(", ")}`;
  return { code: "blobs-absent", message };
}

// The run read on from `cached`, folded with `modules`; a log in a format
// this executor does not read is its refusal, and so is
// an open run some of whose values are absent.
async function read(
  frame: Frame,
  runId: RunId,
  kept: Partial<Kept>,
): Promise<RunState | Failure> {
  const req = { runId, cached: kept.state, modules: kept.modules };
  const noting = notingReads(frame.reader);
  try {
    const state = await readState(noting, req, frame.stop);
    if (isTerminal(state)) return state;
    const absent = heldAbsent(noting.events, kept.state, kept.modules);
    return absent.length === 0 ? state : absentRefusal(runId, absent);
  } catch (error) {
    if (!(error instanceof UnsupportedFormat)) throw error;
    return error.failure;
  }
}

// The run as this executor last saw it, read on from there, and its director,
// resolved by the run's ref and the hash it is under before the lease is
// taken (§8.3): a run with no director here, or one carrying a module it
// has no adapter for or that does not read the run's version of it, is left
// as it was (§5.1).
async function resolve(
  frame: Frame,
  runId: RunId,
): Promise<RunResult | { seen: RunState; director: Director | undefined }> {
  const { options, states } = frame;
  const kept = states.get(runId);
  // A log it cannot read stands at the head it last read, if any.
  const refused = (refusal: Failure, head = kept?.state.head ?? 0) => {
    states.delete(runId);
    return { status: "refused" as const, head, refusal };
  };
  let seen = await read(frame, runId, kept ?? {});
  if ("message" in seen) return refused(seen);
  const { directorRef: ref, directorHash, startHash } = seen.status;
  if (ref === undefined) return { status: "idle", head: 0 };
  const hash = directorHash ?? startHash;
  const director = await options.directors(ref, hash);
  const waits = options.failUnresolved?.(ref) !== true;
  if (director === undefined && waits && !isTerminal(seen)) {
    states.delete(runId);
    return { status: "unresolved", head: seen.head };
  }
  const modules = director?.modules;
  // Folded without the director's modules: fold the run again with them.
  if (modules !== kept?.modules) {
    seen = await read(frame, runId, { modules });
    if ("message" in seen) return refused(seen);
  }
  const refusal = director && moduleRefusal(director, options.ports, seen);
  if (refusal) return refused(refusal, seen.head);
  return { seen, director };
}

const ttlOf = (options: ExecutorOptions): number =>
  options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;

// How long a run at rest keeps its lease, each pull waiting
// at most half the TTL so the lease is renewed between them.
const lingerOf = (options: ExecutorOptions): Linger => ({
  ms: options.lingerMs ?? 0,
  pullMs: Math.floor(ttlOf(options) / 2),
});

// The run's lease, held for this executor until the run is released.
function holding(frame: Frame, runId: RunId) {
  const { options, stop, kept } = frame;
  const { ports, executorId } = options;
  const ttlMs = ttlOf(options);
  return holdLease({
    lease: ports.lease,
    runId,
    executorId,
    ttlMs,
    stop,
    kept,
  });
}

// Read, resolve, lease, fence, cycle, release: every run's frame (§5.1).
async function run(frame: Frame, runId: RunId): Promise<RunResult> {
  const { options, stop, envelopes, states, clock, ids, linger } = frame;
  if (stop.aborted) throw new Error("executor stopped");
  const resolved = await resolve(frame, runId);
  if ("status" in resolved) return resolved;
  const { seen, director } = resolved;
  const { ports } = options;
  const lease = await holding(frame, runId);
  if (!lease) return { status: "busy", head: seen.head };
  const modules = director?.modules;
  const fold = (modules ? moduleFold(modules) : runState).reduce;
  const logDeps: LogDeps = {
    options,
    fold,
    runId,
    lease: lease.lease,
    clock,
    ids,
    halt: lease.halt,
  };
  let log: RunLog | undefined;
  let end: RunResult | undefined;
  try {
    if (!(await fence(logDeps))) {
      // A fence its own stop aborted lost nothing: the lease is released.
      if (!lease.halt.aborted) lease.lose();
      return { status: "lost", head: seen.head };
    }
    const fenced = await read(frame, runId, { state: seen, modules });
    if ("message" in fenced) {
      return { status: "refused", head: seen.head, refusal: fenced };
    }
    log = new RunLog(logDeps, fenced);
    const deps = { runId, ports, envelopes, director, log, lease, ids, linger };
    const bytes = cachedReader(ports.blobs, runId, frame.bytes);
    return (end = await new Cycle({ ...deps, bytes }).run());
  } finally {
    // Left for the next holder unless it came to rest owing nothing.
    const rest = end?.status === "done" || end?.status === "idle";
    await lease.release(!rest || log?.owed === true);
    if (log === undefined || isTerminal(log.state)) states.delete(runId);
    else states.set(runId, { state: log.state, modules });
  }
}

export function createExecutor<const P extends ExecutorPorts>(
  options: ExecutorOptions<P>,
): Executor {
  const stopping = new AbortController();
  const frame: Frame = {
    options,
    clock: options.clock ?? systemClock,
    ids: options.ids ?? randomId,
    reader: filledLog(options.ports.logStore, options.ports.blobs),
    stop: stopping.signal,
    envelopes: new Map(),
    bytes: new BytesCache(),
    states: new Map(),
    kept: new Map(),
    linger: lingerOf(options),
  };
  const active = new Set<Promise<unknown>>();
  return {
    run: (runId): Promise<RunResult> => {
      const work = run(frame, runId);
      active.add(work);
      const forget = (): void => {
        active.delete(work);
      };
      work.then(forget, forget);
      return work;
    },
    stop: async (): Promise<void> => {
      stopping.abort();
      await Promise.allSettled(active);
    },
  };
}
