import {
  acceptInput,
  answerInput,
  cancelInput,
  findRun,
  forkRun,
  pushInput,
  startRequested,
  startRequest,
  hasBytes,
  putInto,
  withBytes,
  type Accepted,
  type Director,
  type RunState,
  type StartOptions,
} from "@corbits-experimental/core-protocol";
import { Failed } from "../app/failed.ts";
import type { Node } from "../app/node/serve.ts";
import type { AnyDirector } from "../app/typed.ts";
import type { Assembled } from "./assemble.ts";
import type { Operator } from "./face.ts";
import { settled } from "./settled.ts";

// What puts something into a run reaches nobody once the runtime is closed.
function refuseClosed({ node }: Assembled, call: string): void {
  if (!node.isClosed) return;
  const message = `the runtime is closed, and ${call} would reach nobody`;
  throw new Failed({ code: "closed", message });
}

// The calls that push an input, each checked as the hub checks it.
export function inputs(
  local: Assembled,
): Pick<Operator, "answer" | "send" | "cancel" | "push"> {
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
export function making(
  local: Assembled,
  { check, definitions }: Node,
): Pick<Operator, "fork"> & {
  start(d: Director, given?: StartOptions): Promise<string>;
} {
  return {
    start: async (d: AnyDirector, given = {}) => {
      refuseClosed(local, "start");
      check(d);
      const runId = given.runId ?? local.ids();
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
