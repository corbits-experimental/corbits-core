// A log copied to another store without its blobs does not run on what is
// missing. The values the log names are left behind, so the second runtime
// refuses the run with code `blobs-absent`, names each value it lacks, and
// writes nothing. Once the blobs follow, the same conversation goes on.

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { agent, isFailed, type Event } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const clerk = agent({
  name: "clerk",
  instructions: "Book rooms. Be brief.",
  conversation: true,
});
const storesIn = (dir: string) => ({
  logStore: createLogStoreJsonl({ dir }),
  lease: createLeaseFs({ dir }),
  inbox: createInboxFs({ dir }),
  blobs: createBlobsFs({ dir }),
});
const sourceDir = mkdtempSync(join(tmpdir(), "intx-here-"));
const targetDir = mkdtempSync(join(tmpdir(), "intx-there-"));

// Every payload goes to the blob store, so the log alone holds no words.
const source = testRuntime({
  stores: storesIn(sourceDir),
  erasable: true,
  replies: ["Noted: a room for Friday."],
});
const chat = source.chat(clerk);
console.log(await chat.send("Book a room for Friday.")); // "Noted: a room for Friday."

const runId = chat.id;
const stored = await chat.run.log({ stored: true });
await source[Symbol.asyncDispose]();
const targetStores = storesIn(targetDir);
await copyLogWithoutBlobs(runId, stored, targetStores);

// The target runtime will not run on what it cannot read, and it says what
// is missing.
await using target = testRuntime({
  stores: targetStores,
  replies: ["Booked for 3 pm."],
});
const moved = target.open(clerk, runId);
const refusal = await moved.settled().catch((error: unknown) => error);
const failed = isFailed(refusal) ? refusal : undefined;
console.log(failed?.code); // "blobs-absent"
console.log(failed?.message.includes("/trigger/payload sha256-")); // true
// Nothing was written: the log is the seven events copied.
console.log((await moved.log({ stored: true })).length); // 7

// The blobs follow, and the conversation goes on from where it was.
cpSync(join(sourceDir, runId, "blobs"), join(targetDir, runId, "blobs"), {
  recursive: true,
});
console.log(await target.chat(clerk, { runId }).send("Make it 3 pm.")); // "Booked for 3 pm."

rmSync(sourceDir, { recursive: true });
rmSync(targetDir, { recursive: true });

// Appending to a log store takes the run's lease, as an executor would
// hold it. The store numbers the events again, so their `seq` is dropped.
async function copyLogWithoutBlobs(
  copiedRunId: string,
  storedEvents: readonly Event[],
  stores: ReturnType<typeof storesIn>,
): Promise<void> {
  const events = storedEvents.map(({ seq: _seq, ...event }) => event);
  const acquired = await stores.lease.acquire({
    runId: copiedRunId,
    executorId: "mover",
    ttlMs: 5_000,
  });
  if (!acquired.ok) throw new Error("the run is busy");
  const { lease } = acquired;
  await stores.logStore.append({
    runId: copiedRunId,
    expectedSeq: 0,
    lease,
    events,
  });
  await stores.lease.release({ runId: copiedRunId, lease });
}
