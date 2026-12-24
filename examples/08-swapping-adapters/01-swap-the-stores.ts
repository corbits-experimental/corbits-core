// A run keeps what it needs in four stores, and each store is a port. The
// log store holds its events. The lease says which process may run it now,
// so two never run it at once. The inbox holds inputs that have arrived but
// are not in the log yet. The blob store holds values too large for the
// log. Any adapter of each port will do, and the four need not come from
// one family. The same agent runs on files alone, then on a sqlite database
// beside a lease kept in files, and ends the same way.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { agent } from "@corbits-experimental/core";
import { sqlite } from "@corbits-experimental/core/sqlite";
import { testRuntime } from "@corbits-experimental/core/testing";

const greeter = agent({ name: "greeter", instructions: "Be brief." });
const storeDir = mkdtempSync(join(tmpdir(), "intx-stores-"));

await using onFiles = testRuntime({
  replies: ["Hello!"],
  stores: {
    logStore: createLogStoreJsonl({ dir: storeDir }),
    lease: createLeaseFs({ dir: storeDir }),
    inbox: createInboxFs({ dir: storeDir }),
    blobs: createBlobsFs({ dir: storeDir }),
  },
});
const first = await onFiles.start(greeter, "hi");
console.log(await first.output()); // "Hello!"
console.log(readdirSync(join(storeDir, first.id)).toSorted()); // ["head.json", "lease.json", "log.jsonl"]

// `sqlite` gives all four stores in one database. The lease beside it takes
// the place of its own.
using database = sqlite(":memory:");
await using mixed = testRuntime({
  replies: ["Hello again!"],
  stores: { ...database, lease: createLeaseFs({ dir: storeDir }) },
});
const second = await mixed.start(greeter, "hi");
console.log(await second.output()); // "Hello again!"
console.log(readdirSync(join(storeDir, second.id))); // ["lease.json"]

rmSync(storeDir, { recursive: true });
