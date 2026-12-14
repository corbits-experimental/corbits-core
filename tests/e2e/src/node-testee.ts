// The reference node for node conversations (rule
// node-task.drive): the reference node wired to the four in-memory stores
// (`createStoresMemory`), which conversation-testee.ts serves beside the
// ports and the hub. A deployer's own node testee is `nodeTestee` with its
// own wiring in place of `createStoresMemory`.

import { createStoresMemory } from "@corbits-experimental/core-local";
import {
  nodeTestee,
  type ConversationTestee,
} from "@corbits-experimental/core-protocol/conformance";

const MEMORY_WIRING =
  "wired(log-store=memory, lease=memory, inbox=memory, blobs=memory)";

// The reference node on fresh in-memory stores for every row.
export function memoryNode(): ConversationTestee {
  return nodeTestee(
    (clock) => Promise.resolve(createStoresMemory(clock ? { clock } : {})),
    MEMORY_WIRING,
  );
}
