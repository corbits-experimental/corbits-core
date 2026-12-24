// The reference node for node conversations (rule
// node-task.drive): the reference node wired to the four in-memory stores
// (`storesInMemory`), which conversation-testee.ts serves beside the
// ports and the hub. A deployer's own node testee is `nodeTestee` with its
// own wiring in place of `storesInMemory`.

import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import type { Stores } from "@corbits-experimental/core";
import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import {
  nodeTestee,
  type ConversationTestee,
} from "@corbits-experimental/core-protocol/conformance";

const MEMORY_WIRING =
  "wired(log-store=memory, lease=memory, inbox=memory, blobs=memory)";

// The lease and the inbox read the row's clock, where it gives one.
function storesInMemory(clock?: () => Date): Stores {
  const timed = clock ? { clock } : {};
  return {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(timed),
    inbox: createInboxMemory(timed),
    blobs: createBlobsMemory(),
  };
}

// The reference node on fresh in-memory stores for every row.
export function memoryNode(): ConversationTestee {
  return nodeTestee(
    (clock) => Promise.resolve(storesInMemory(clock)),
    MEMORY_WIRING,
  );
}
