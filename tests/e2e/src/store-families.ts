// The store families the stores matrix runs on that keep no database:
// memory, and jsonl with the fs lease and inbox. sql-families.ts holds the
// others.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import type { Ports } from "@corbits-experimental/core-protocol";

type Stores = Pick<Ports, "logStore" | "lease" | "inbox">;

// One backing store. `connect` opens fresh adapters onto it, as a restarted
// process would; `dispose` closes what was opened and deletes the backing.
export interface Backing {
  connect(): Stores;
  dispose(): Promise<void>;
}

export interface Family {
  readonly name: string;
  open(): Promise<Backing>;
}

// The backing is the adapters themselves, so each connect hands back the
// same ones, as a process restarted beside them would find them.
export const memory: Family = {
  name: "memory",
  open: () => {
    const stores = {
      logStore: createLogStoreMemory(),
      lease: createLeaseMemory(),
      inbox: createInboxMemory(),
    };
    return Promise.resolve({
      connect: () => stores,
      dispose: () => Promise.resolve(),
    });
  },
};

export const jsonl: Family = {
  name: "jsonl",
  open: async () => {
    const { dir, remove } = await tempDir();
    return {
      connect: () => ({
        logStore: createLogStoreJsonl({ dir: join(dir, "log") }),
        lease: createLeaseFs({ dir: join(dir, "lease") }),
        inbox: createInboxFs({ dir: join(dir, "inbox") }),
      }),
      dispose: remove,
    };
  },
};

export async function tempDir(): Promise<{
  dir: string;
  remove: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "intx-stores-"));
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}
