import type { Clock } from "../clock.ts";
import type { DrivenPortName } from "../events/port-ops.ts";
import type { ExecutorId, RunId } from "../shapes/ids.ts";
import type { Ports } from "../ports/ports.ts";
import type { Director } from "../modules/director.ts";
import type { ModuleAdapter } from "../modules/module.ts";
import type { Failure } from "../shapes/misc.ts";

// What any executor is given. The log store, lease and inbox
// are what it runs on; a driven port it lacks is an intent it answers with a
// failed outcome, so an application wires only the ports its directors use.
export interface ExecutorOptions<P extends ExecutorPorts = ExecutorPorts> {
  readonly executorId: ExecutorId;
  // A module's adapter goes under the module's name.
  readonly ports: P & CheckedPorts<P>;
  // Resolves a run's `directorRef` and the hash it is under, none before a run names one; undefined is a run it cannot
  // resolve. `directorRegistry` is the rule every node here uses.
  readonly directors: (
    ref: string,
    hash?: string,
  ) => Promise<Director | undefined>;
  // Given only by a node that knows no other executor serves its runs: true
  // for a ref no director of any version here resolves. A run of that ref
  // `directors` cannot resolve then fails with `director-not-found` instead
  // of waiting for an executor that can. A run of a ref held only at other
  // hashes is left `unresolved`: that version may be given back (§8.3).
  readonly failUnresolved?: (ref: string) => boolean;
  readonly clock?: Clock;
  readonly ids?: () => string;
  readonly leaseTtlMs?: number;
  // How long a cycle that has come to rest keeps the run's lease and waits
  // in `inbox.pull` for an input before it releases: an input
  // in that time is taken without another claim. Default 0, release at once.
  readonly lingerMs?: number;
}

// `blobs`, when given, keeps the run's large payloads.
export type ExecutorPorts = {
  readonly logStore: Pick<Ports["logStore"], "append" | "read" | "head">;
  readonly lease: Pick<Ports["lease"], "acquire" | "renew" | "release">;
  readonly inbox: Pick<Ports["inbox"], "pull" | "ack">;
  readonly blobs?: Pick<Ports["blobs"], "put" | "get" | "stat">;
} & Partial<Pick<Ports, DrivenPortName>> &
  ModulePorts;

// What an executor is given beside the protocol's ports: a module's adapter
// under the module's name, read only for a director that carries the module.
export type ModulePorts = { readonly [module: string]: unknown };

// A node's `ports` as written, checked: a port of the protocol under its own
// name, and under any other name only the adapter of the module of that
// name (`<module>.adapter(...)`), so a misspelt port does not compile. A
// value typed with `ModulePorts`' index signature is taken as it is.
export type CheckedPorts<P> = {
  readonly [K in keyof P]: string extends K
    ? unknown
    : K extends keyof Ports
      ? P[K]
      : ModuleAdapter<K & string>;
};

// `done`: the run has its terminal event and nothing in flight. `idle`: it
// waits for an input. `busy`: another executor holds the lease. `lost`: this
// executor stopped touching the run part-way (lease lost, fenced out, store
// conflict or `stop()`); the next executor to acquire it recovers from the
// log. `unresolved`: no director this executor has resolves the run's
// `directorRef` at the hash it is under; it wrote nothing, and an executor
// that has it may run it. `refused`: this executor cannot run it, and
// `refusal` says why. Having written nothing and taken no lease: the log is
// in a format it does not read (`unsupported-format`), its director carries
// a module whose adapter it was not given (`unserved-module`), or a module
// at a version that does not read one the run declares (`module-version`). Having fenced and released the lease: the run's state
// holds a value its blob store does not (`blobs-absent`). No retry by this
// executor changes any of these.
export type RunOutcome =
  "done" | "idle" | "busy" | "lost" | "unresolved" | "refused";

export interface RunResult {
  readonly status: RunOutcome;
  readonly head: number;
  readonly refusal?: Failure;
}

export interface Executor {
  run(runId: RunId): Promise<RunResult>;
  stop(): Promise<void>;
}

// How a node gets an executor, so the one it runs is swappable.
export type ExecutorFactory = (options: ExecutorOptions) => Executor;
