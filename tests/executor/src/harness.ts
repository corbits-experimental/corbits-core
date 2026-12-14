// The conformance suite's executor helpers over the reference executor and
// the memory stores.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createExecutor } from "@corbits-experimental/core-executor";
import type { Director } from "@corbits-experimental/core-protocol";
import {
  setup as setupOn,
  type ExecutorFixture,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";

export function memoryStores(): Stores {
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  };
}

export const memory: ExecutorFixture = {
  stores: () => Promise.resolve(memoryStores()),
};

// One run of `createExecutor` on `stores`, fresh memory ones unless given.
export function setup(
  handlers: Parameters<typeof setupOn>[2],
  director: Director,
  {
    leaseTtlMs = 1_000,
    stores = memoryStores(),
  }: { readonly leaseTtlMs?: number; readonly stores?: Stores } = {},
): ReturnType<typeof setupOn> {
  const fixture = { stores: () => Promise.resolve(stores) };
  return setupOn(createExecutor, fixture, handlers, director, leaseTtlMs);
}
