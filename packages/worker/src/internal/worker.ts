import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { directorTools } from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  createRemotePorts,
  directorRegistry,
  type DrivenPortName,
  type Executor,
  type ExecutorId,
  type ExecutorFactory,
  type CheckedPorts,
  type ModulePorts,
  type Ports,
  type Director,
  type RemotePorts,
  type RemotePortsOptions,
  type RunId,
  type Tools,
  unservedModule,
} from "@corbits-experimental/core-protocol";
import { workCalls } from "./claim.ts";
import { claimLoop, drain, type Loop } from "./loop.ts";

type WorkerPorts = Partial<Pick<Ports, DrivenPortName>> & ModulePorts;

// The hub and how every call reaches it: `endpoint`,
// and an executor `token`, whose credential names the executor. An https:
// or wss: endpoint, or http: or ws: on loopback, unless `insecure`:
// anything else is refused when the worker is made. The endpoint's scheme
// chooses the transport unless `transport` is given; `codec` is JSON
// unless given.
export interface WorkerOptions<
  P extends WorkerPorts = WorkerPorts,
> extends RemotePortsOptions {
  // The directors a run may name, with every director they reach through
  // `Director.directors`; the hub offers only runs of these.
  readonly directors: readonly Director[];
  // Older versions of those directors, kept for the runs in flight under
  // their hashes and the children those runs spawn; a
  // run naming no hash, or one none of these holds, goes to `directors`.
  readonly previous?: readonly Director[];
  // The ports the executor drives; the hub serves the other three. A
  // director's intent for a port not given fails with a port-error; `tools`
  // defaults to the tools the directors carry with their handlers, and
  // `access` to a policy that allows everything, as `@corbits-experimental/core-local`'s does.
  // A module's adapter goes under the module's name.
  readonly ports?: P & CheckedPorts<P>;
  // What makes the executor; default the reference one, `createExecutor`.
  readonly executor?: ExecutorFactory;
  // Runs driven at once; default 8.
  readonly concurrency?: number;
  // How long the hub may hold a claim with nothing to offer before it
  // answers empty (`waitMs`); default 20 s, at most 30 s. A
  // claim the hub held is made again at once. 0: the hub answers at once,
  // and the worker polls, `backoffMs` apart.
  readonly claimWaitMs?: number;
  // The pause after a claim that failed, or that started nothing when
  // `claimWaitMs` is 0, and before a run that was busy elsewhere or whose
  // cycle threw is tried again; default 250 ms.
  readonly backoffMs?: number;
  // How long a cycle at rest keeps a run's lease and waits for an input
  // before it releases it (`lingerMs`); default 0. Given to
  // the default executor; a factory given `executor` takes its own.
  readonly lingerMs?: number;
  // What the worker carries on from: a claim the hub could not answer (no
  // `runId`) and a run whose cycle threw, both tried again after
  // `backoffMs`, and a run this worker cannot run (`refused (<code>): ...`,
  // the executor's refusal), which it leaves for another worker. Default: a
  // line on stderr for each. What stops the worker `stopped` rejects with.
  readonly onError?: (error: unknown, runId?: RunId) => void;
}

// It claims and runs work from its creation. Disposing it stops claiming,
// lets running cycles finish, and cuts off any still running after 30 s, as
// a crash would; the next executor to hold such a run recovers it from the
// log.
export interface Worker extends AsyncDisposable {
  // Resolves once a disposed worker stops claiming. Rejects when the hub
  // refuses the worker (any 4xx answer to `work.identity` or a claim but
  // 408 and 429: its token, or the format it writes), which no retry fixes: the worker has stopped
  // claiming, and the error names the hub, the status and what to fix.
  readonly stopped: Promise<void>;
}

// What a worker given no `onError` does with what it carries on from.
const report = (error: unknown, runId?: RunId): void => {
  const message = error instanceof Error ? error.message : String(error);
  const what = runId === undefined ? "claim" : `run ${runId}`;
  console.error(`worker: ${what}: ${message}`);
};

// Each run's own director's tools, unless a tools port is given; a tool
// without its handler may still run on a given isolation port.
function toolsOf(options: WorkerOptions): Tools {
  const { ports = {}, directors, previous = [] } = options;
  const { port, unserved } = directorTools([...directors, ...previous]);
  if (unserved[0] && !ports.tools && !ports.isolation) {
    throw new Error(unserved[0]);
  }
  return ports.tools ?? port;
}

// The executor behind the worker, its stores the hub's.
function executorOf(
  options: WorkerOptions,
  hub: RemotePorts,
  executorId: ExecutorId,
  tools: Tools,
): Executor {
  const { directors, previous = [], lingerMs } = options;
  const create = options.executor ?? createExecutor;
  return create({
    executorId,
    ports: {
      ...options.ports,
      tools,
      // `@corbits-experimental/core-local`'s default, so a director means the same there.
      access:
        options.ports?.access ?? createAccessStatic({ rules: [allowAll] }),
      logStore: hub.logStore,
      lease: hub.lease,
      inbox: hub.inbox,
      blobs: hub.blobs,
    },
    directors: directorRegistry(directors, previous),
    ...(lingerMs === undefined ? {} : { lingerMs }),
  });
}

export function createWorker<const P extends WorkerPorts = WorkerPorts>(
  options: WorkerOptions<P>,
): Worker {
  const { directors, previous = [] } = options;
  const unserved = unservedModule(
    [...directors, ...previous],
    options.ports ?? {},
  );
  if (unserved) throw new Error(unserved.message);
  // Every call to the hub, the claim's and the ports' alike, goes over one
  // transport, so all of them hold to one rule.
  const hub = createRemotePorts(options);
  const tools = toolsOf(options);
  let made: Executor | undefined;
  const refusedBy = Promise.withResolvers<never>();
  const stopping = new AbortController();
  const loop: Loop = {
    executor: (executorId) =>
      (made ??= executorOf(options, hub, executorId, tools)),
    made: () => made,
    ...workCalls({
      remote: hub,
      endpoint: options.endpoint,
      directors,
      previous,
    }),
    concurrency: options.concurrency ?? 8,
    claimWaitMs: options.claimWaitMs ?? 20_000,
    backoffMs: options.backoffMs ?? 250,
    stopping,
    active: new Map(),
    onError: options.onError ?? report,
    refuse: (error): void => {
      refusedBy.reject(error);
      stopping.abort();
    },
  };
  const looping = claimLoop(loop);
  let drained: Promise<void> | undefined;
  return {
    stopped: Promise.race([refusedBy.promise, looping]),
    [Symbol.asyncDispose]: () =>
      (drained ??= drain(loop, looping).then(() => hub[Symbol.asyncDispose]())),
  };
}
