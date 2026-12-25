import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createBlobsMemory,
  type DrivenPortName,
  type ModulePorts,
  type Ports,
} from "@corbits-experimental/core-protocol";

// The four storage ports a node is wired to, from one backend.
export type Stores = Pick<Ports, "logStore" | "lease" | "inbox" | "blobs">;

// The ports the runtime is a node over: its stores, of which its executor
// calls its own operations, and any of the ports it drives with intents.
export type LocalPorts = Stores &
  Partial<Pick<Ports, DrivenPortName>> &
  ModulePorts;

// The four storage ports in this process's memory, in one call: what the
// runtime defaults to, and the wiring a node conversation
// runs against when no other is given. `clock` drives the lease and the
// inbox, the two stores that read time.
export function createStoresMemory(
  options: { readonly clock?: () => Date } = {},
): Stores {
  const { clock } = options;
  const timed = clock === undefined ? {} : { clock };
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(timed),
    inbox: createInboxMemory(timed),
    blobs: createBlobsMemory(),
  };
}
