import {
  acceptInput,
  answerInput,
  cancelInput,
  deleteRun,
  directorOf,
  eraseRun,
  eraseUnnamed,
  eraseValues,
  findRun,
  followEvents,
  forkRun,
  hasBytes,
  hasLabels,
  keptStates,
  openGates,
  pushInput,
  putInto,
  readState,
  runReport,
  startRequest,
  startRequested,
  bytesReader,
  withBytes,
  type Accepted,
  type Director,
  type Event,
  type Failure,
  type KeptStates,
  type RunReport,
  type RunState,
  type StartOptions,
} from "@corbits-experimental/core-protocol";
import { Failed, speaking } from "../failed.ts";
import type { Node } from "../node/serve.ts";
import type { AnyDirector } from "../typed.ts";
import type { Assembled } from "./assemble.ts";
import type { Operator } from "./face.ts";

// A node procedure's answer, or its refusal thrown: the Failure the hub
// answers the same call with, in the hub's words.
function settled<T extends { ok: true }>(
  result: T | { ok: false; error: Failure },
): T {
  if (!result.ok) throw new Failed(result.error);
  return result;
}

// What puts something into a run reaches nobody once the runtime is closed.
function refuseClosed({ node }: Assembled, call: string): void {
  if (!node.isClosed) return;
  const message = `the runtime is closed, and ${call} would reach nobody`;
  throw new Failed({ code: "closed", message });
}

// The calls that push an input, each checked as the hub checks it.
function inputs(
  local: Assembled,
): Pick<Operator, "answer" | "send" | "cancel" | "push"> {
  const { ids } = local.executor;
  const push = async (
    runId: string,
    accept: (state: RunState) => Accepted,
  ): Promise<void> => {
    settled(await pushInput(local, runId, accept));
  };
  // An input's bytes, put into its run before the input names them. One
  // with none is pushed without yielding to the run in between.
  const putBytes = <T>(runId: string, value: T): Promise<T> =>
    withBytes(value, putInto(local.ports.blobs, runId));
  return {
    answer: async (gate, answer) => {
      refuseClosed(local, "answer");
      if (gate === undefined) {
        const message = "no open gate to answer";
        throw new Failed({ code: "not-found", message });
      }
      const { runId, gateId } = gate;
      const given = hasBytes(answer) ? await putBytes(runId, answer) : answer;
      await push(runId, (state) =>
        answerInput(state, { gateId, answer: given, inputId: ids() }),
      );
    },
    send: async (runId, content) => {
      refuseClosed(local, "send");
      await push(runId, (state) =>
        acceptInput(state, {
          kind: "input.message",
          data: { inputId: ids(), message: { content } },
        }),
      );
    },
    cancel: async (runId, cancel) => {
      refuseClosed(local, "cancel");
      await push(runId, (state) =>
        cancelInput(state, { ...cancel, inputId: ids() }),
      );
    },
    push: async (runId, input) => {
      refuseClosed(local, "push");
      const given = hasBytes(input) ? await putBytes(runId, input) : input;
      await push(runId, (state) => acceptInput(state, given));
    },
  };
}

// Starts a run of a director, which the runtime holds from then on.
async function startOf(
  local: Assembled,
  director: Director,
  given: StartOptions & { readonly runId: string },
): Promise<string> {
  local.add(director);
  const req = startRequest(director.ref, given);
  if (!hasBytes(req)) {
    return settled(await startRequested(local.executor, req)).runId;
  }
  // Its trigger's bytes are put into the run before it starts.
  const ready = await withBytes(req, putInto(local.ports.blobs, given.runId));
  return settled(await startRequested(local.executor, ready)).runId;
}

// The calls that make a run, each telling `serving` the definition it is of
// before its first decision asks for it.
function making(
  local: Assembled,
  { check, definitions }: Node,
): Pick<Operator, "fork"> & {
  start(d: Director, given?: StartOptions): Promise<string>;
} {
  return {
    start: async (d: AnyDirector, given = {}) => {
      refuseClosed(local, "start");
      check(d);
      const runId = given.runId ?? local.executor.ids();
      const wasBound = definitions.isBound(runId);
      definitions.bind(runId, d, true);
      try {
        return await startOf(local, d, { ...given, runId });
      } catch (error) {
        if (!wasBound) definitions.forget(runId);
        throw error;
      }
    },
    fork: async (from, fork) => {
      refuseClosed(local, "fork");
      const { status } = settled(await findRun(local, from)).state;
      const { directorRef: ref = "", directorHash: hash } = status;
      const d = await definitions.of(from, { ref, hash });
      const forked = await forkRun(local.executor, { from, ...fork });
      const { runId } = settled(forked);
      if (d) definitions.bind(runId, d);
      return runId;
    },
  };
}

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
