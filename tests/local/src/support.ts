// What the local tests share: stores a second runtime can take over, and a
// call's refusal.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { LocalError } from "@corbits-experimental/core-local";
import type {
  Inbox,
  Lease,
  LogStore,
} from "@corbits-experimental/core-protocol";

// Stores in memory that outlive the runtime given them, for the next one.
export function memoryStores(): {
  logStore: LogStore;
  lease: Lease;
  inbox: Inbox;
} {
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  };
}

// The LocalError `promise` rejects with; anything else fails the test.
export async function refusal(promise: Promise<unknown>): Promise<LocalError> {
  const error = await promise.then(
    () => "resolved",
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof LocalError)) throw new TypeError("not refused");
  return error;
}
