import {
  filledLog,
  readState,
  type Event,
  type Director,
  type Executor,
  type ExecutorFactory,
  type ExecutorOptions,
  type RunResult,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { tellingStuck } from "../changed.ts";
import { serve, serving, type Serving } from "../serving.ts";
import type { AnyDirector } from "../typed.ts";
import type { Definitions } from "./definitions.ts";

type Ports = Pick<ExecutorOptions["ports"], "logStore" | "blobs">;

/** Reads a run from the stores of a node that is made later. */
export function laterStates(): {
  stateOf: (runId: string) => Promise<RunState>;
  logOf: (runId: string) => Promise<readonly Event[]>;
  from: (ports: Ports) => void;
} {
  const { promise: reader, resolve } =
    Promise.withResolvers<ReturnType<typeof filledLog<Ports["logStore"]>>>();
  return {
    stateOf: async (runId) => readState(await reader, { runId }),
    logOf: async (runId) => (await reader).read({ runId }),
    from: ({ logStore, blobs }) => {
      resolve(filledLog(logStore, blobs));
    },
  };
}

const NOT_HERE = undefined;
/** Makes an executor that finds the definition of each run by itself. */
export type Finding = (options: Omit<ExecutorOptions, "directors">) => Executor;
export interface Cycles {
  /** The cycle a run is in now, where this node is at work on it. */
  of(runId: string): Serving | undefined;
  /** Whether it is at work on any run. */
  isAtWork(): boolean;
  /** `lower`, given to each run with the definition that is its own. */
  over(lower: ExecutorFactory): Finding;
}
interface Around {
  readonly definitions: Definitions;
  readonly states: ReturnType<typeof laterStates>;
  readonly begin: (runId: string) => Serving;
  /** The definition as this node runs it. */
  readonly as: (d: AnyDirector) => Director;
}

// The children a run starts are of the definitions its own holds: it is learned as they are written down.
const learning = (
  logStore: Ports["logStore"],
  definitions: Definitions,
): Ports["logStore"] => ({
  read: (req, signal) => logStore.read(req, signal),
  head: (req, signal) => logStore.head(req, signal),
  append: (req, signal) => {
    for (const e of req.events) {
      if (e.kind === "child.spawned") {
        const { childRunId, directorRef: ref, directorHash: hash } = e.data;
        definitions.spawned(req.runId, childRunId, { ref, hash });
      }
    }
    return logStore.append(req, signal);
  },
});

export function cyclesOf({ definitions, states, begin, as }: Around): Cycles {
  const now = new Map<string, Serving>();
  const directors: ExecutorOptions["directors"] = async (ref, hash) => {
    const cycle = serving();
    const d = cycle && (await definitions.of(cycle.runId, { ref, hash }));
    if (!d) return NOT_HERE;
    cycle.definition = d;
    return tellingStuck(as(d), cycle);
  };
  const one = (executor: Executor, runId: string): Promise<RunResult> => {
    const cycle = begin(runId);
    now.set(runId, cycle);
    return serve(cycle, async () => {
      try {
        const result = await executor.run(runId);
        if (result.status === "done") definitions.forget(runId);
        return result;
      } finally {
        now.delete(runId);
      }
    });
  };
  return {
    of: (runId) => now.get(runId),
    isAtWork: () => now.size > 0,
    over: (lower) => (options) => {
      const { logStore } = options.ports;
      states.from(options.ports);
      const ports = {
        ...options.ports,
        logStore: learning(logStore, definitions),
      };
      const executor = lower({ ...options, ports, directors });
      return {
        run: (runId) => one(executor, runId),
        stop: () => executor.stop(),
      };
    },
  };
}
