import {
  hasLabels,
  acceptInput,
  answerInput,
  cancelInput,
  deleteRun,
  eraseRun,
  eraseUnnamed,
  eraseValues,
  findRun,
  followEvents,
  forkRun,
  keptStates,
  openGates,
  pushInput,
  readState,
  runReport,
  startRequested,
  startRequest,
  hasBytes,
  bytesReader,
  putInto,
  withBytes,
  type Accepted,
  type BytesReader,
  type CancelRequest,
  type Event,
  type Failure,
  type GateAnswer,
  type GateRef,
  type KeptStates,
  type NewInput,
  type OpenGate,
  type Director,
  type RunReport,
  type RunState,
  type StartOptions,
  type Labels,
  type ValueRef,
} from "@corbits-experimental/core-protocol";
import { LocalError } from "./local-error.ts";
import {
  assemble,
  type Assembled,
  type LocalRuntimeOptions,
} from "./assemble.ts";
import type { LocalPorts } from "./ports.ts";

export interface ForkOptions {
  // The seq of the last event the copy keeps.
  readonly through: number;
}

// Disposing it stops the executor mid-cycle, as a crash would; the log
// stays as it is.
export interface LocalRuntime extends AsyncDisposable {
  // Appends the run's `run.started` and returns its id, for a run another
  // call drives, or one not driven yet.
  start(director: Director, options?: StartOptions): Promise<string>;
  // Drives the run, and every child it spawns, until it has ended or waits
  // on something only a caller can send (an answer, a module's input, a
  // message, a signal).
  // Rejects with an error from work nobody awaited (a timer's wakeup, a
  // child's drive), which also stops the runtime.
  run(runId: string): Promise<RunReport>;
  // Starts a run as `start` does and drives it as above; the report
  // carries its `runId`.
  run(director: Director, options?: StartOptions): Promise<RunReport>;
  // Answers an open gate; refused when there is none.
  answer(gate: GateRef | undefined, answer: GateAnswer): Promise<void>;
  // A chat message to the run's conversation.
  send(runId: string, content: string): Promise<void>;
  cancel(runId: string, cancel: CancelRequest): Promise<void>;
  // Any input: a signal, or one of the above built by hand.
  push(runId: string, input: NewInput): Promise<void>;
  // A new run whose log is the run's first `through` events; `run` drives
  // it on from there.
  fork(runId: string, options: ForkOptions): Promise<string>;
  state(runId: string): Promise<RunState>;
  // Whole, each value the run's blobs hold put back; `stored`, as the log
  // holds them, which is what a chain covers.
  events(
    runId: string,
    read?: { readonly stored?: boolean },
  ): Promise<readonly Event[]>;
  // The bytes a value of the run names, or a range of them.
  bytes(runId: string): BytesReader;
  // Erases an ended run's content and keeps its log, so its chain still
  // verifies: first the `values.erased` that makes
  // every value read absent, then its blobs and its undelivered inputs.
  // Given `values`, only theirs, each by its position or bytes by their
  // blob, of a run that need not have ended but whose state no longer
  // holds them. Given `{ unnamed: true }`, every blob nothing names.
  erase(
    runId: string,
    values?: readonly ValueRef[] | { readonly unnamed: true },
  ): Promise<void>;
  // Removes an ended run: its blobs and undelivered inputs, then its log;
  // of an id with no log, what was put or queued under it (`no-such-run`).
  delete(runId: string): Promise<void>;
  // The run's events as they are appended, from the first; ends after its
  // terminal event or once the runtime is disposed.
  watch(runId: string): AsyncIterable<Event>;
  // The gates open in `runId`'s tree, or on every live run of its stores,
  // of the runs carrying `labels`: the rows of the hub's `GET /gates`.
  gates(query?: { runId?: string; labels?: Labels }): Promise<OpenGate[]>;
}

// A node procedure's answer, or its refusal thrown in the hub's words.
function settled<T extends { ok: true }>(
  result: T | { ok: false; error: Failure },
): T {
  if (!result.ok) throw new LocalError(result.error);
  return result;
}

async function* watching(
  local: Assembled,
  value: string,
): AsyncGenerator<Event> {
  const { runId } = settled(await findRun(local, value));
  const stop = local.node.stopped;
  const wait = (): Promise<void> => local.appends.wait(runId, stop);
  yield* followEvents(local.reader, { runId }, wait, stop);
}

// The calls that push an input, each checked as the hub checks it.
function inputs(
  local: Assembled,
): Pick<LocalRuntime, "answer" | "send" | "cancel" | "push"> {
  const { ids } = local;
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
      if (gate === undefined) {
        const message = "no open gate to answer";
        throw new LocalError({ code: "not-found", message });
      }
      const { gateId } = gate;
      const given = hasBytes(answer)
        ? await putBytes(gate.runId, answer)
        : answer;
      await push(gate.runId, (state) =>
        answerInput(state, { gateId, answer: given, inputId: ids() }),
      );
    },
    send: (runId, content) =>
      push(runId, (state) =>
        acceptInput(state, {
          kind: "input.message",
          data: { inputId: ids(), message: { content } },
        }),
      ),
    cancel: (runId, cancel) =>
      push(runId, (state) => cancelInput(state, { ...cancel, inputId: ids() })),
    push: async (runId, input) => {
      const given = hasBytes(input) ? await putBytes(runId, input) : input;
      await push(runId, (state) => acceptInput(state, given));
    },
  };
}

// A run's state with the states of its director's modules folded beside
// the kernel's, so `module.read(report.state)` reads
// them; the kernel's views are the same either way. `folded` keeps each
// run's last such state, so a look folds only what was appended since.
async function withModules(
  local: Assembled,
  folded: KeptStates,
  state: RunState,
): Promise<RunState> {
  const { runId, directorRef, directorHash, startHash } = state.status;
  if (runId === undefined || directorRef === undefined) return state;
  const hash = directorHash ?? startHash;
  const modules = (await local.executor.directors(directorRef, hash))?.modules;
  if (!modules?.length) return state;
  return folded.read(runId, (cached) =>
    readState(local.reader, { runId, cached, modules }),
  );
}

// Erasing and deleting a run, after which nothing kept of it is read
// again: each forgets the run in `states`, the kernel's and the module
// states alike.
function removals(
  local: Assembled,
  folded: KeptStates,
): Pick<LocalRuntime, "erase" | "delete"> {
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

// Starts a run of a director, which the runtime holds from then on.
// What a caller reads of a run: its events, and the bytes they name.
function reading(local: Assembled): Pick<LocalRuntime, "events" | "bytes"> {
  return {
    events: async (runId, read = {}) => {
      const log = read.stored ? local.ports.logStore : local.reader;
      const found = settled(await findRun(local, runId));
      return log.read({ runId: found.runId });
    },
    bytes: (runId) => bytesReader(local.ports.blobs, runId),
  };
}

function starting(
  local: Assembled,
  disposed: () => boolean,
): (director: Director, given?: StartOptions) => Promise<string> {
  return async (director, given = {}) => {
    if (disposed()) throw new Error("the runtime is disposed");
    local.add(director);
    const req = startRequest(director.ref, given);
    if (!hasBytes(req)) {
      return settled(await startRequested(local.executor, req)).runId;
    }
    // Its trigger's bytes are put into the run before it starts, under the
    // id it will have.
    const runId = req.runId ?? local.ids();
    const put = withBytes(req, putInto(local.ports.blobs, runId));
    const ready = { ...(await put), runId };
    return settled(await startRequested(local.executor, ready)).runId;
  };
}

export function createLocalRuntime<
  const P extends Partial<LocalPorts> = Partial<LocalPorts>,
>(options: LocalRuntimeOptions<P> = {}): LocalRuntime {
  const local = assemble(options);
  const { node, states } = local;
  const find = async (runId: string) => settled(await findRun(local, runId));
  const folded = keptStates();
  let disposed = false;
  const start = starting(local, () => disposed);
  const run = async (
    target: string | Director,
    given?: StartOptions,
  ): Promise<RunReport> => {
    const runId =
      typeof target === "string" ? target : await start(target, given);
    const driven = await node.drive((await find(runId)).runId);
    const state = await withModules(local, folded, driven);
    return runReport(state, await states.tree(driven));
  };
  return {
    start,
    run,
    ...inputs(local),
    fork: async (runId, fork) =>
      settled(await forkRun(local.executor, { from: runId, ...fork })).runId,
    state: async (runId) =>
      withModules(local, folded, (await find(runId)).state),
    ...reading(local),
    ...removals(local, folded),
    watch: (runId) => watching(local, runId),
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
    [Symbol.asyncDispose]: () => {
      disposed = true;
      return node.stop();
    },
  };
}
