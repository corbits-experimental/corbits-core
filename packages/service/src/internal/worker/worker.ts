import { createExecutor } from "@corbits-experimental/core-executor";
import {
  Failed,
  type Adapters,
  type Duration,
} from "@corbits-experimental/core";
import {
  ms,
  nodeOf,
  reaching,
  reachOf,
  versionsOf,
  type AnyDirector,
  type NodeOptions,
} from "@corbits-experimental/core/node";
import {
  createRemotePorts,
  unservedModule,
  type Executor,
  type ExecutorFactory,
  type ExecutorOptions,
  type RemotePorts,
  type RemotePortsOptions,
  type RunId,
} from "@corbits-experimental/core-protocol";
import { untilAsked, type Asked } from "../until-asked.ts";
import { workCalls } from "./claim.ts";
import { claimLoop, drain, type Loop } from "./loop.ts";

/** What a worker takes, beside how each call reaches the hub (`codec`, `transport`, `insecure`, ..). */
export interface WorkOptions<A extends Adapters = Adapters>
  extends
    Omit<RemotePortsOptions, "endpoint">,
    Omit<NodeOptions<A>, "uses">,
    Asked {
  /** `https:` or `wss:`, or `http:` or `ws:` on this machine, unless `insecure`. */
  readonly hub: string;
  /** Its credential names the executor that the log says did the work. */
  readonly token: string;
  readonly uses: readonly AnyDirector[];
  /** How long a dead worker's runs wait before another takes them; 30s unless given. */
  readonly lease?: Duration;
  /** What makes the executor; the reference one, `createExecutor`, unless given. */
  readonly executor?: ExecutorFactory;
  /** How many runs it drives at once; 8 unless given. */
  readonly concurrency?: number;
  /** How long the hub may hold a claim with nothing to offer before it answers empty; 20 s unless given, at most 30 s. A claim the hub held is made again at once. 0: the hub answers at once, and the worker asks every `backoffMs`. */
  readonly claimWaitMs?: number;
  /** The pause after a claim that failed, or that started nothing when `claimWaitMs` is 0, and before a run that was busy elsewhere or whose cycle threw is tried again; 250 ms unless given. */
  readonly backoffMs?: number;
  /** How long a cycle at rest keeps a run's lease and waits for an input before it lets it go; 0 unless given. */
  readonly lingerMs?: number;
  /** Told, in place of `onWarning`, what the worker carries on from: a claim the hub could not answer (no `runId`) and a run whose cycle threw, both tried again after `backoffMs`, and a run this worker cannot run (`refused (<code>): ...`), which it leaves for another worker. What stops the worker `stopped` rejects with. */
  readonly onError?: (error: unknown, runId?: RunId) => void;
}
/** It claims and runs work from its creation. Disposing it stops claiming, lets running cycles finish, and cuts off any still running after 30 s, as a crash would; the next executor to hold such a run recovers it from the log. */
export interface Working extends AsyncDisposable {
  /** Comes back once a disposed worker takes no more work; throws where the hub refuses it. */
  readonly stopped: Promise<void>;
}

const AGAIN_MS = 60_000;
// A worker tries on; the same trouble is told once a minute and not at every try.
function telling(warn: (message: string) => void): Loop["onError"] {
  let last = { message: "", at: 0 };
  return (error, runId) => {
    const why = error instanceof Error ? error.message : String(error);
    const message = `worker: ${runId === undefined ? "" : `run ${runId}: `}${why}`;
    const at = Date.now();
    if (message === last.message && at - last.at < AGAIN_MS) return;
    last = { message, at };
    warn(message);
  };
}

type Node = ReturnType<typeof nodeOf>;
type Made = Loop["executor"];
// The executor behind the worker: its stores are the hub's, its other ports the node's.
function executorsOf(options: WorkOptions, node: Node, hub: RemotePorts): Made {
  const { adapters, lease: ttl, lingerMs } = options;
  const { executor = createExecutor } = options;
  const { logStore, lease, inbox, blobs } = hub;
  const make = node.executorOver((o) =>
    executor({ ...o, ...(ttl ? { leaseTtlMs: ms(ttl) } : {}) }),
  );
  return (executorId) =>
    make({
      executorId,
      // A port that is given as undefined is one that is not given.
      ports: {
        ...adapters,
        ...node.ports,
        logStore,
        lease,
        inbox,
        blobs,
      } as ExecutorOptions["ports"],
      ...(lingerMs === undefined ? {} : { lingerMs }),
    });
}

/** Works on a hub's runs until it is disposed or the process is asked to end. */
export function worker<A extends Adapters = Adapters>(
  options: WorkOptions<A>,
): Working {
  const { hub: endpoint, uses, adapters } = options;
  if (options.lease && options.executor) {
    throw new TypeError(
      "worker: give lease, or an executor that keeps its own",
    );
  }
  const node = nodeOf(options);
  if (!adapters?.tools) node.settleRules();
  const previous = uses.flatMap((d) => versionsOf(d).slice(1));
  const unserved = unservedModule([...reachOf(uses)], adapters ?? {});
  if (unserved) throw new Failed(unserved);
  // Every call to the hub, the claim's and the ports' alike, goes over one
  // transport, so all of them hold to one rule.
  const fetch = reaching(endpoint, options.fetch);
  const remote = createRemotePorts({ ...options, endpoint, fetch });
  const make = executorsOf(options, node, remote);
  let made: Executor | undefined;
  const refusedBy = Promise.withResolvers<never>();
  const stopping = new AbortController();
  const loop: Loop = {
    executor: (executorId) => (made ??= make(executorId)),
    made: () => made,
    ...workCalls({ remote, endpoint, directors: uses, previous }),
    concurrency: options.concurrency ?? 8,
    claimWaitMs: options.claimWaitMs ?? 20_000,
    backoffMs: options.backoffMs ?? 250,
    stopping,
    active: new Map(),
    onError: options.onError ?? telling(node.warn),
    refuse: (error): void => {
      refusedBy.reject(error);
      stopping.abort();
    },
  };
  const looping = claimLoop(loop);
  const { dispose } = untilAsked(options, async () => {
    await drain(loop, looping);
    await remote[Symbol.asyncDispose]();
  });
  return {
    stopped: Promise.race([refusedBy.promise, looping]),
    [Symbol.asyncDispose]: dispose,
  };
}
