// A run keeps what it needs in three stores, and each store is a port. The
// log store holds its events. The lease says which process may run it now,
// so two never run it at once. The inbox holds inputs that have arrived but
// are not in the log yet. Any adapter of each port will do, and the three
// need not come from one family. The same agent runs on files alone, then
// on a sqlite log beside a lease kept in files, and ends the same way.

import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({ id: "greeter", systemPrompt: "Be brief." });
const storeDir = mkdtempSync(join(tmpdir(), "intx-stores-"));

const onFiles = await runLocal(agent, {
  input: "hi",
  script: ["Hello!"],
  ports: {
    logStore: createLogStoreJsonl({ dir: storeDir }),
    lease: createLeaseFs({ dir: storeDir }),
    inbox: createInboxFs({ dir: storeDir }),
  },
});
console.log(onFiles.output); // "Hello!"
console.log(readdirSync(join(storeDir, onFiles.runId)).toSorted()); // ["head.json", "lease.json", "log.jsonl"]

// A port left out of `ports` keeps its default: here the memory inbox.
const database = new Database(":memory:");
const mixed = await runLocal(agent, {
  input: "hi",
  script: ["Hello again!"],
  ports: {
    logStore: createLogStoreSqlite({ database }),
    lease: createLeaseFs({ dir: storeDir }),
  },
});
console.log(mixed.output); // "Hello again!"
console.log(readdirSync(join(storeDir, mixed.runId))); // ["lease.json"]

database.close();
rmSync(storeDir, { recursive: true });
