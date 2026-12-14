import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import type { HubPorts } from "@corbits-experimental/core-hub";
import type { Choices } from "./shared.ts";

// The adapters that keep runs in memory or in DATA_DIR.

export const FILE_LOG_STORES: Choices<HubPorts["logStore"]> = {
  memory: () => createLogStoreMemory(),
  jsonl: (shared) => createLogStoreJsonl({ dir: shared.dir() }),
};

export const FILE_LEASES: Choices<HubPorts["lease"]> = {
  memory: () => createLeaseMemory(),
  fs: (shared) => createLeaseFs({ dir: shared.dir() }),
};

export const FILE_INBOXES: Choices<HubPorts["inbox"]> = {
  memory: () => createInboxMemory(),
  fs: (shared) => createInboxFs({ dir: shared.dir() }),
};
