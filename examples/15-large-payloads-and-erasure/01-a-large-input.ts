// A payload too large for an event moves out of the log into a blob store.
// Given a blob store, the run takes a document of half a megabyte, the
// model is shown all of it, and the log keeps only its name. No setting is
// needed: a payload over 16 KiB moves, and a smaller one stays in its
// event. A value in its event cannot be erased, so the whole run is not;
// its values in blobs are, by name, and that deletes the document and
// nothing else, even though every store here keeps its files in one
// directory. A runtime given no blob store keeps one in memory, so the
// same start runs there too.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import {
  createLocalRuntime,
  type LocalError,
} from "@corbits-experimental/core-local";
import { ofKind } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({ id: "reader", systemPrompt: "Summarize." });
const document = "All work and no play makes a dull log. ".repeat(13_000);
const storeDir = mkdtempSync(join(tmpdir(), "intx-blobs-"));

await using runtime = createLocalRuntime({
  ports: {
    logStore: createLogStoreJsonl({ dir: storeDir }),
    lease: createLeaseFs({ dir: storeDir }),
    inbox: createInboxFs({ dir: storeDir }),
    blobs: createBlobsFs({ dir: storeDir }),
  },
  script: ["One line, over and over."],
});
const { runId, status } = await runtime.run(agent, { input: document });
console.log(status); // "completed"

// Read as stored, every event is small, and the document is named where it
// was.
const stored = await runtime.events(runId, { stored: true });
const largestEventSize = Math.max(
  ...stored.map((event) => JSON.stringify(event).length),
);
console.log(document.length); // 507000
console.log(largestEventSize < 16_384); // true
console.log(stored[0]?.blobs?.map((blob) => blob.path)); // ["/trigger/payload"]

// Read whole, the events hold the document again, in what the model was
// shown too.
const wholeEvents = await runtime.events(runId);
const [firstTurn] = ofKind(wholeEvents, "turn.appended");
console.log(JSON.stringify(firstTurn).includes(document)); // true

// The short reply stayed in its event, so the whole run is not erased.
const refusedCode = (erasing: Promise<void>) =>
  erasing.catch((error: LocalError) => error.failure.code);
console.log(await refusedCode(runtime.erase(runId))); // "values-inline"

// Erasing the values in blobs removes the blobs. The log and the lease stay,
// and the log gains the record of the erasure.
const blobDir = join(storeDir, runId, "blobs");
console.log(readdirSync(blobDir).length > 0); // true
const inBlobs = stored.flatMap((event) =>
  (event.blobs ?? []).map(({ path }) => ({ seq: event.seq, path })),
);
await runtime.erase(runId, inBlobs);
console.log(readdirSync(blobDir)); // []
console.log(readdirSync(join(storeDir, runId)).toSorted()); // ["blobs", "head.json", "lease.json", "log.jsonl"]
const storedAfterErase = await runtime.events(runId, { stored: true });
console.log(storedAfterErase.length === stored.length + 1); // true

// Given no blob store, the runtime keeps the document in memory.
await using withoutBlobs = createLocalRuntime({
  ports: { logStore: createLogStoreJsonl({ dir: storeDir }) },
  script: ["One line."],
});
console.log((await withoutBlobs.run(agent, { input: document })).status); // "completed"

rmSync(storeDir, { recursive: true });
