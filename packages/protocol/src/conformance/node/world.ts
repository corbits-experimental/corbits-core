import { randomId, systemClock } from "../../internal/ambient.ts";
import { filledLog } from "../../internal/blobs/filled-log.ts";
import type { Clock } from "../../internal/clock.ts";
import type { Ports } from "../../internal/ports/ports.ts";
import { runStates, type RunStates } from "../../internal/node/run-states.ts";
import type { StartNode } from "../../internal/node/start.ts";
import { faults, type Faults } from "./faults.ts";

// The world a node conversation plays in: a node wired to
// four stores, the deployer's own or the reference's in-memory ones, and
// the row's own handle on those stores, through which it acts as another
// party (an executor appending, a client pushing) and looks at what they
// hold. The node reaches the stores through the fault wrapper.

// The four storage ports a node is wired to, as one deployment opens them.
export type Wiring = Pick<Ports, "logStore" | "lease" | "inbox" | "blobs"> & {
  dispose?(): Promise<void>;
};

// Opens a fresh wiring, reading time from `clock` when one is given.
export type Wire = (clock?: Clock) => Promise<Wiring>;

// The node under test: what every node operation of the reference takes.
export type WorldNode = StartNode & {
  readonly ports: Required<StartNode["ports"]>;
  readonly states: RunStates;
};

// What a row may set of the node before it acts: where large values go,
// how long the node's start leases last, the event ids it mints, in order
// (a random one once they run out), and the time its own clock stands at,
// when it is not the stores', and
// `blobs: false` for a node with no blob store.
export interface NodeSettings {
  readonly spill?: { readonly over: number };
  readonly leaseTtlMs?: number;
  readonly ids?: readonly string[];
  readonly now?: string;
  readonly blobs?: false;
}

function minter(ids: readonly string[] | undefined): () => string {
  const left = [...(ids ?? [])];
  return () => left.shift() ?? randomId();
}

export interface World {
  readonly stores: Wiring;
  readonly faults: Faults;
  node: WorldNode;
  configure(settings: NodeSettings): void;
}

// A node operation as a node conversation calls it, over a JSON request.
export type NodeOp = (
  world: World,
  req: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

// The id the node acts under, as `run.started`'s actor and the lease's
// holder.
export const NODE_ID = "node";

export async function openWorld(wire: Wire, clock?: Clock): Promise<World> {
  const stores = await wire(clock);
  const wrapper = faults();
  const ports = {
    logStore: wrapper.wrap("log-store", stores.logStore),
    lease: wrapper.wrap("lease", stores.lease),
    inbox: wrapper.wrap("inbox", stores.inbox),
    blobs: wrapper.wrap("blobs", stores.blobs),
  };
  const nodeOf = ({
    ids,
    now,
    blobs,
    ...settings
  }: NodeSettings): WorldNode => ({
    ports:
      blobs === false
        ? ({ ...ports, blobs: undefined } as unknown as WorldNode["ports"])
        : ports,
    executorId: NODE_ID,
    clock: now === undefined ? (clock ?? systemClock) : () => new Date(now),
    ids: minter(ids),
    states: runStates(filledLog(ports.logStore, ports.blobs)),
    ...settings,
  });
  const world: World = {
    stores,
    faults: wrapper,
    node: nodeOf({}),
    configure: (settings) => {
      world.node = nodeOf(settings);
    },
  };
  return world;
}
