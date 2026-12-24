import type { RunId } from "../shapes/ids.ts";
import type { LogReader } from "../blobs/filled-log.ts";
import type { ListRunsRequest } from "../ports/log-store.ts";
import { spawnOrder } from "../projections/readers.ts";
import type { RunState } from "../projections/run-state.ts";
import { readState } from "./read-state.ts";
import type { Labels } from "../shapes/misc.ts";

// A node's folded runs: the state of each run it looks at,
// kept so the next look folds only what was appended since.
export interface RunStates {
  // The run as its log stands now; head 0 for a run with no log.
  state(runId: RunId, signal?: AbortSignal): Promise<RunState>;
  // Every run whose log holds no terminal event, of those carrying
  // `labels` when given.
  live(signal?: AbortSignal, labels?: Labels): Promise<RunState[]>;
  // The run and every descendant that has not ended as its parent sees it,
  // each run before its children and children in the order spawned.
  tree(state: RunState, signal?: AbortSignal): Promise<RunState[]>;
  // Drops what is kept of the run, so the next look reads its log again:
  // after its content was erased (§3.7) or the run deleted.
  forget(runId: RunId): void;
}

// How many folded runs are kept unless a node says otherwise. Past it the
// least recently read is dropped, and the next read of it folds its log
// again from the start.
const DEFAULT_CAP = 10_000;

// The states a node keeps of runs, however it folds them: `runStates`
// keeps the kernel's, and a node that folds module states beside them
// (§3.8) keeps those in one of its own, so each is kept out of a forgotten
// run the same way.
export interface KeptStates {
  // `fold` from the state kept of the run, keeping what it answers.
  read(
    runId: RunId,
    fold: (cached?: RunState) => Promise<RunState>,
  ): Promise<RunState>;
  // Drops the state kept of the run and what any read of it under way
  // would keep.
  forget(runId: RunId): void;
}

// The latest state of up to `cap` runs. Reads of one run may overlap; the
// state kept is the one with the furthest head, so a slow read never puts
// an older state back.
export function keptStates(cap = DEFAULT_CAP): KeptStates {
  const kept = new Map<RunId, RunState>();
  // The reads of each run under way. `forget` drops a run's, so a read
  // that began before an erase, and may hold the erased content, answers
  // its caller but keeps nothing; a run is here only while it is read.
  const reading = new Map<RunId, Set<object>>();
  const keep = (runId: RunId, state: RunState): void => {
    const latest = kept.get(runId);
    kept.delete(runId);
    kept.set(runId, latest && latest.head > state.head ? latest : state);
    const [oldest] = kept.keys();
    if (kept.size > cap && oldest !== undefined) kept.delete(oldest);
  };
  return {
    read: async (runId, fold) => {
      const read = {};
      const reads = reading.get(runId) ?? new Set();
      reading.set(runId, reads.add(read));
      try {
        const state = await fold(kept.get(runId));
        if (state.head > 0 && reading.get(runId)?.has(read)) {
          keep(runId, state);
        }
        return state;
      } finally {
        reads.delete(read);
        if (reads.size === 0 && reading.get(runId) === reads) {
          reading.delete(runId);
        }
      }
    },
    forget: (runId) => {
      kept.delete(runId);
      reading.delete(runId);
    },
  };
}

// `readState` over `logStore`, keeping the latest state of up to `cap` runs.
export function runStates(logStore: LogReader, cap = DEFAULT_CAP): RunStates {
  const kept = keptStates(cap);
  // One page with no limit is every such run; a run that changes while it
  // is read is read as it is then.
  const live = async (
    signal?: AbortSignal,
    labels?: Labels,
  ): Promise<RunState[]> => {
    const req: ListRunsRequest = { live: true, ...(labels ? { labels } : {}) };
    const page = await logStore.listRuns(req, signal);
    return Promise.all(page.runIds.map((runId) => states.state(runId, signal)));
  };
  const states: RunStates = {
    state: (runId, signal) =>
      kept.read(runId, (cached) =>
        readState(logStore, { runId, cached }, signal),
      ),
    live,
    tree: async (state, signal) => {
      const open = spawnOrder(state.children).filter(
        (child) => child.status === undefined,
      );
      const below = await Promise.all(
        open.map(async (child) =>
          states.tree(await states.state(child.childRunId, signal), signal),
        ),
      );
      return [state, ...below.flat()];
    },
    forget: (runId) => kept.forget(runId),
  };
  return states;
}
