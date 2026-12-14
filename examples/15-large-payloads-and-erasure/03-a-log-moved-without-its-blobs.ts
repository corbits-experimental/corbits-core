// A log copied to another store without its blobs does not run on what is
// missing. The values the log names are left behind, so the second runtime
// refuses the run with code `blobs-absent`, names each value it lacks, and
// writes nothing. Once the blobs follow, the same run goes on.

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobsFs } from "@corbits-experimental/core-adapter-blobs-fs";
import { createInboxFs } from "@corbits-experimental/core-adapter-inbox-fs";
import { createLeaseFs } from "@corbits-experimental/core-adapter-lease-fs";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import {
  createLocalRuntime,
  LocalError,
} from "@corbits-experimental/core-local";
import type { Event } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "clerk",
  systemPrompt: "Book rooms. Be brief.",
  conversation: "open",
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
const sourceRuntime = createLocalRuntime({
  ports: storesIn(sourceDir),
  spill: { over: 0 },
  script: ["Noted: a room for Friday."],
});
const { runId, reply } = await sourceRuntime.run(agent, {
  input: "Book a room for Friday.",
});
console.log(reply); // "Noted: a room for Friday."

const stored = await sourceRuntime.events(runId, { stored: true });
await sourceRuntime[Symbol.asyncDispose]();
const targetPorts = storesIn(targetDir);
await copyLogWithoutBlobs(runId, stored, targetPorts);

// The target runtime will not run on what it cannot read, and it says what
// is missing.
await using targetRuntime = createLocalRuntime({
  ports: targetPorts,
  directors: [agent],
  script: ["Booked for 3 pm."],
});
const runError = await targetRuntime
  .run(runId)
  .catch((error: unknown) => error);
const failure = runError instanceof LocalError ? runError.failure : undefined;
console.log(failure?.code); // "blobs-absent"
console.log(failure?.message.includes("/trigger/payload sha256-")); // true
// Nothing was written: the log is the nine events copied.
console.log((await targetRuntime.events(runId, { stored: true })).length); // 9

// The blobs follow, and the run goes on from where it was.
cpSync(join(sourceDir, runId, "blobs"), join(targetDir, runId, "blobs"), {
  recursive: true,
});
await targetRuntime.send(runId, "Make it 3 pm.");
console.log((await targetRuntime.run(runId)).reply); // "Booked for 3 pm."

rmSync(sourceDir, { recursive: true });
rmSync(targetDir, { recursive: true });

// Appending to a log store takes the run's lease, as an executor would
// hold it. The store numbers the events again, so their `seq` is dropped.
async function copyLogWithoutBlobs(
  copiedRunId: string,
  storedEvents: readonly Event[],
  ports: ReturnType<typeof storesIn>,
): Promise<void> {
  const events = storedEvents.map(({ seq: _seq, ...event }) => event);
  const acquired = await ports.lease.acquire({
    runId: copiedRunId,
    executorId: "mover",
    ttlMs: 5_000,
  });
  if (!acquired.ok) throw new Error("the run is busy");
  const { lease } = acquired;
  await ports.logStore.append({
    runId: copiedRunId,
    expectedSeq: 0,
    lease,
    events,
  });
  await ports.lease.release({ runId: copiedRunId, lease });
}
