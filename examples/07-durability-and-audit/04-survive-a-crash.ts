// A run outlives the process that ran it. The first runtime keeps its run
// in a sqlite file, and it is disposed while a tool call is still working,
// as a crash would cut it off. A second runtime over the same file picks
// the run up. The call that was cut off becomes an error result, and the
// model carries on.

import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const databaseDir = mkdtempSync(join(tmpdir(), "intx-crash-"));
const database = new Database(join(databaseDir, "runs.db"));
const ports = {
  logStore: createLogStoreSqlite({ database }),
  lease: createLeaseSqlite({ database }),
  inbox: createInboxSqlite({ database }),
};

const { promise: backupStarted, resolve: markBackupStarted } =
  Promise.withResolvers<void>();
// This backup never finishes: the process dies during it.
const backup = defineTool({
  name: "backup",
  description: "Back up the database.",
  handler: () => {
    markBackupStarted();
    return new Promise(() => {});
  },
});
const agent = defineAgent({
  id: "operator",
  systemPrompt: "Back up the database when asked.",
  tools: [backup],
});

const crashingRuntime = createLocalRuntime({
  ports,
  script: [callTool("backup")],
});
const runId = await crashingRuntime.start(agent, { input: "Back up now." });
const interrupted = crashingRuntime.run(runId);
await backupStarted;
await crashingRuntime[Symbol.asyncDispose](); // the crash
console.log((await interrupted).status); // "running"

// This runtime did not start the run, so it is given the agent to go on
// with.
await using recoveringRuntime = createLocalRuntime({
  ports,
  directors: [agent],
  script: ["The backup was interrupted; please run it again."],
});
const finished = await recoveringRuntime.run(runId);

console.log(finished.status); // "completed"
console.log(toolResults(finished.state).map((result) => result.text)); // ["backup failed: intent.tools.run was in flight when its executor stopped"]

database.close();
rmSync(databaseDir, { recursive: true });
