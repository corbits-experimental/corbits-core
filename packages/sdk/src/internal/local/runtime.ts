import {
  hasLabels,
  deleteRun,
  directorOf,
  eraseRun,
  eraseUnnamed,
  eraseValues,
  findRun,
  followEvents,
  keptStates,
  openGates,
  readState,
  runReport,
  bytesReader,
  type Event,
  type KeptStates,
  type Director,
  type RunReport,
  type RunState,
  type StartOptions,
} from "@corbits-experimental/core-protocol";
import { speaking } from "../app/failed.ts";
import type { Node } from "../app/node/serve.ts";
import type { AnyDirector } from "../app/typed.ts";
import type { Assembled } from "./assemble.ts";
import { inputs, making } from "./calls.ts";
import type { Operator } from "./face.ts";
import { settled } from "./settled.ts";

async function* watching(
  local: Assembled,
  value: string,
  { from = 1, signal }: { from?: number; signal?: AbortSignal } = {},
): AsyncGenerator<Event> {
  const { runId } = settled(await findRun(local, value));
  const { stopped } = local.node;
  const stop = signal ? AbortSignal.any([signal, stopped]) : stopped;
  const wait = (): Promise<void> => local.appends.wait(runId, stop);
  yield* followEvents(local.reader, { runId, fromSeq: from }, wait, stop);
}

// The modules whose states a kept state holds: a run may be read by one
// version of its definition and then by another.
const foldedBy = new WeakMap<RunState, Director["modules"]>();

// A run's state with the states of its director's modules folded beside
// the kernel's, so `module.read(report.state)` reads
// them; the kernel's views are the same either way. `folded` keeps each
// run's last such state, so a look folds only what was appended since.
async function withModules(
  { reader }: Assembled,
  { definitions }: Node,
  folded: KeptStates,
  state: RunState,
  own?: AnyDirector,
): Promise<RunState> {
  const { runId } = state.status;
  if (runId === undefined) return state;
  const held = await directorOf(
    (ref, hash) => definitions.reading(runId, { ref, hash }, own),
    state,
  );
  const modules = held?.modules;
  if (!modules?.length) return state;
  return folded.read(runId, async (kept) => {
    // What other modules folded says nothing of these.
    const cached = kept && foldedBy.get(kept) === modules ? kept : undefined;
    const now = await readState(reader, { runId, cached, modules });
    foldedBy.set(now, modules);
    return now;
  });
}

// Erasing and deleting a run, after which nothing kept of it is read
// again: each forgets the run in `states`, the kernel's and the module
// states alike.
function removals(
  local: Assembled,
  folded: KeptStates,
): Pick<Operator, "erase" | "delete"> {
  const states = {
    forget: (runId: string): void => {
      local.states.forget(runId);
      folded.forget(runId);
    },
  };
  return {
    erase: async (runId, values) => {
      const node = { ...local.executor, states };
      settled(
        values === undefined
          ? await eraseRun(node, runId)
          : "unnamed" in values
            ? await eraseUnnamed(node, runId)
            : await eraseValues(node, runId, values),
      );
    },
    delete: async (runId) => {
      settled(await deleteRun({ ...local.executor, states }, runId));
    },
  };
}

// What a caller reads of a run: its events, and the bytes they name.
function reading(local: Assembled): Pick<Operator, "events" | "bytes"> {
  return {
    events: async (runId, read = {}) => {
      const log = read.stored ? local.ports.logStore : local.reader;
      const found = settled(await findRun(local, runId));
      return log.read({ runId: found.runId });
    },
    bytes: (runId) => bytesReader(local.ports.blobs, runId),
  };
}

export interface Driven {
  readonly operator: Operator;
  // A run's state, read by the definition its caller says it is of.
  readonly stateOf: (runId: string, d?: AnyDirector) => Promise<RunState>;
}

// The runtime over `local`, which tells `serving` the definition each run is
// of; what it refuses is a `Failed`.
export function localRuntime(local: Assembled, serving: Node): Driven {
  const { node, states } = local;
  const find = async (runId: string) => settled(await findRun(local, runId));
  const folded = keptStates();
  const { start, fork } = making(local, serving);
  const stateOf: Driven["stateOf"] = async (runId, d) =>
    withModules(local, serving, folded, (await find(runId)).state, d);
  const run = async (
    target: string | Director,
    given?: StartOptions,
  ): Promise<RunReport> => {
    const own = typeof target === "string" ? undefined : target;
    const runId = own ? await start(own, given) : String(target);
    const driven = await node.drive((await find(runId)).runId);
    const state = await withModules(local, serving, folded, driven, own);
    return runReport(state, await states.tree(driven));
  };
  const operator = speaking<Operator>({
    start,
    run,
    fork,
    ...inputs(local),
    state: (runId) => stateOf(runId),
    ...reading(local),
    ...removals(local, folded),
    watch: (runId, follow) => watching(local, runId, follow),
    // The store lists only the live runs carrying `labels`; a tree is
    // filtered here.
    gates: async ({ runId, labels } = {}) => {
      if (runId === undefined) {
        return openGates(await states.live(undefined, labels));
      }
      const tree = await states.tree((await find(runId)).state);
      return openGates(
        tree.filter(({ status }) => hasLabels(status.labels, labels)),
      );
    },
    [Symbol.asyncDispose]: () => node.close(),
  });
  return { operator, stateOf };
}
