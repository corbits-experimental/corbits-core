import { timeoutSchedule } from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  runStates,
  type ExecutorOptions,
  type Director,
  type LogStore,
  type RunStates,
  type LogReader,
  type SpillOptions,
  filledLog,
  withIntegrity,
  withSpill,
} from "@corbits-experimental/core-protocol";
import { ms } from "../app/json.ts";
import type { Node } from "../app/node/serve.ts";
import { LocalNode } from "./node.ts";
import { registry } from "./registry.ts";
import { agreed, wirePorts, type Wired } from "./ports.ts";
import type { LocalPorts } from "./stores.ts";
import { Wakeups } from "./wakeups.ts";

// How long a lease lasts before another process may take a run over.
const LEASE_TTL_MS = 30_000;

export interface Assembled {
  readonly node: LocalNode;
  readonly appends: Wakeups;
  readonly ports: LocalPorts;
  // The log store read with its blobs' values put back.
  readonly reader: LogReader;
  readonly states: RunStates;
  // The executor's options, which also start runs under
  // its own id, with the node's spill threshold for what it writes itself.
  readonly executor: Omit<ExecutorOptions<LocalPorts>, "directors"> & {
    readonly spill?: SpillOptions;
  };
  readonly add: (director: Director) => void;
  readonly ids: () => string;
}

// The runtime's log store: behind `withSpill`, which spills and measures
// every append, so the node and not its executor decides what leaves the
// log; and with a scheme, behind `withIntegrity`, the
// node's door, which seals what is stored (§2.4).
function doorOf(
  { stores, integrity }: Wired,
  { blobs }: LocalPorts,
  spill: SpillOptions | undefined,
  appends: Wakeups,
): LogStore {
  const { logStore } = stores;
  const sealed =
    integrity === undefined
      ? logStore
      : withIntegrity(logStore, { scheme: integrity });
  return withSpill(appends.appending(sealed), blobs, spill);
}

// The runtime of `options`, which serves each run with what `serving` finds
// for it.
export function assemble(options: Wired, serving: Node): Assembled {
  const leased = options.lease ? { leaseTtlMs: ms(options.lease) } : {};
  const own = agreed(options, serving);
  const wakeups = new Wakeups();
  const appends = new Wakeups();
  const directors = registry(options);
  const wired = wirePorts(options, serving);
  const ports = {
    ...wired,
    logStore: doorOf(options, wired, own.spill, appends),
    inbox: wakeups.notifying(wired.inbox),
  };
  const clock = options.clock ?? ((): Date => new Date());
  const ids = options.ids ?? ((): string => crypto.randomUUID());
  // The only executor on these stores: a ref none of its directors holds at
  // any version fails the run rather than waiting for one that never comes;
  // a run under a version it does not hold is refused and reported.
  const executor: Assembled["executor"] = {
    ...own,
    ports,
    failUnresolved: (ref) => !directors.holds(ref),
    clock,
    ids,
    leaseTtlMs: LEASE_TTL_MS,
  };
  const reader = filledLog(ports.logStore, ports.blobs);
  const states = runStates(reader);
  const create = serving.executorOver(options.executor ?? createExecutor);
  const node = new LocalNode({
    executor: create({ ...executor, ...leased }),
    states,
    wakeups,
    appends,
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
  };
}
