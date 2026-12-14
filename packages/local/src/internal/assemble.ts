import {
  directorTools,
  timeoutSchedule,
  type DirectorTools,
  type Schedule,
} from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  directorRegistry,
  reachable,
  runStates,
  type Blobs,
  type Clock,
  type ExecutorFactory,
  type ExecutorOptions,
  type Director,
  type IntegrityScheme,
  type LogStore,
  type RunStates,
  type LogReader,
  type SpillOptions,
  filledLog,
  unservedModule,
  withIntegrity,
  withSpill,
} from "@corbits-experimental/core-protocol";
import { LocalNode } from "./node.ts";
import { wirePorts, type LocalPorts, type PortOptions } from "./ports.ts";
import { Wakeups } from "./wakeups.ts";

export interface LocalRuntimeOptions<
  P extends Partial<LocalPorts> = Partial<LocalPorts>,
> extends PortOptions<P> {
  // Directors a run may name that no started director reaches through
  // `Director.directors`: the director of a run started elsewhere, to resume.
  readonly directors?: readonly Director[];
  // Older versions of directors, kept for the runs in flight under their
  // hashes and the children those runs spawn. A run that
  // names no hash, or one none of these holds, goes to the current director
  // of its ref.
  readonly previous?: readonly Director[];
  // Who holds the leases and appends; default `local-<uuid>`.
  readonly executorId?: string;
  // Stamps every event and says when a timer is due.
  readonly clock?: Clock;
  // Mints event ids, input ids and run ids.
  readonly ids?: () => string;
  // How the node waits, for the next timer or to retry a run another
  // executor holds: runs `fn` after `ms` and returns a cancel. setTimeout
  // unless given; with `clock`, the seam a test drives time through.
  readonly setTimer?: Schedule;
  // What makes the executor; default the reference one, `createExecutor`.
  readonly executor?: ExecutorFactory;
  // The scheme the runtime, a node, seals its logs with at its log store:
  // every event appended, `run.started` included, is linked and, when it
  // signs, proven there; none, and nothing is sealed.
  readonly integrity?: IntegrityScheme;
  // Which payloads leave the log for the blob store:
  // those over 16 KiB unless given; `{ over: 0 }` sends them all, so a
  // run's whole content can be erased.
  readonly spill?: SpillOptions;
}

// How long a lease lasts before another process may take a run over.
const LEASE_TTL_MS = 30_000;

// The directors runs may name: those given, every director started, and what
// each reaches through `Director.directors`. A later start of a ref replaces
// the director it named. `served` is what the default tools and isolation
// ports run, each call its own run's director's tools.
function registry(options: LocalRuntimeOptions) {
  const { tools: given = [], ports = {}, previous = [] } = options;
  const unserved = unservedModule(previous, ports);
  if (unserved) throw new Error(unserved.message);
  let roots = new Map<string, Director>();
  let lookup = directorRegistry([], previous);
  let served = directorTools(previous, given);
  const add = (director: Director): void => {
    const refusal = unservedModule([director], ports);
    if (refusal) throw new Error(refusal.message);
    const next = new Map(roots).set(director.ref, director);
    const nextLookup = directorRegistry([...next.values()], previous);
    const tools = directorTools([...next.values(), ...previous], given);
    if (tools.unserved[0] && !ports.tools && !ports.isolation) {
      throw new Error(tools.unserved[0]);
    }
    [roots, lookup, served] = [next, nextLookup, tools];
  };
  for (const director of options.directors ?? []) add(director);
  return {
    lookup: (ref: string, hash?: string) => lookup(ref, hash),
    // Whether any version of `ref` is held, current or previous.
    holds: (ref: string): boolean =>
      reachable([...roots.values(), ...previous]).some((d) => d.ref === ref),
    add,
    served: (): DirectorTools => served,
  };
}

export interface Assembled {
  readonly node: LocalNode;
  readonly appends: Wakeups;
  readonly ports: LocalPorts;
  // The log store read with its blobs' values put back.
  readonly reader: LogReader;
  readonly states: RunStates;
  // The executor's options, which also start runs under
  // its own id, with the node's spill threshold for what it writes itself.
  readonly executor: ExecutorOptions<LocalPorts> & {
    readonly spill?: SpillOptions;
  };
  readonly add: (director: Director) => void;
  readonly ids: () => string;
  readonly spill?: SpillOptions;
}

// The runtime's log store: behind `withSpill`, which spills and measures
// every append, so the node and not its executor decides what leaves the
// log; and with a scheme, behind `withIntegrity`, the
// node's door, which seals what is stored (§2.4).
function doorOf(
  options: LocalRuntimeOptions,
  wired: { readonly logStore: LogStore; readonly blobs?: Blobs | undefined },
  appends: Wakeups,
): LogStore {
  const { integrity, spill } = options;
  const sealed =
    integrity === undefined
      ? wired.logStore
      : withIntegrity(wired.logStore, { scheme: integrity });
  return withSpill(appends.appending(sealed), wired.blobs, spill);
}

export function assemble(options: LocalRuntimeOptions): Assembled {
  const wakeups = new Wakeups();
  const appends = new Wakeups();
  const directors = registry(options);
  const wired = wirePorts(options, directors.served);
  const { spill } = options;
  const ports = {
    ...wired,
    logStore: doorOf(options, wired, appends),
    inbox: wakeups.notifying(wired.inbox),
  };
  const clock = options.clock ?? ((): Date => new Date());
  const ids = options.ids ?? ((): string => crypto.randomUUID());
  // The only executor on these stores: a ref none of its directors holds at
  // any version fails the run rather than waiting for one that never comes;
  // a run under a version it does not hold is refused and reported.
  const executor: Assembled["executor"] = {
    executorId: options.executorId ?? `local-${crypto.randomUUID()}`,
    ports,
    directors: directors.lookup,
    failUnresolved: (ref) => !directors.holds(ref),
    clock,
    ids,
    leaseTtlMs: LEASE_TTL_MS,
    ...(spill === undefined ? {} : { spill }),
  };
  const reader = filledLog(ports.logStore, ports.blobs);
  const states = runStates(reader);
  const create = options.executor ?? createExecutor;
  const node = new LocalNode({
    executor: create(executor),
    states,
    wakeups,
    duties: { ...executor, state: states.state },
    clock,
    setTimer: options.setTimer ?? timeoutSchedule,
  });
  return {
    node,
    appends,
    ports,
    reader,
    states,
    executor,
    ids,
    add: directors.add,
    ...(spill === undefined ? {} : { spill }),
  };
}
