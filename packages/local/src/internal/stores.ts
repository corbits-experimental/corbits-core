import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createBlobsMemory,
  type Ports,
} from "@corbits-experimental/core-protocol";

// The four storage ports a node is wired to, from one backend.
export type Stores = Pick<Ports, "logStore" | "lease" | "inbox" | "blobs">;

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
