// A run outlives the process that ran it. The first runtime keeps its run
// in a sqlite file, and it is closed while a tool call is still working, as
// a crash would cut it off. A second runtime over the same file picks the
// run up. The call that was cut off becomes an error result, and the model
// carries on.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agent, tool, toolResults } from "@corbits-experimental/core";
import { sqlite } from "@corbits-experimental/core/sqlite";
import { testRuntime } from "@corbits-experimental/core/testing";

const databaseDir = mkdtempSync(join(tmpdir(), "intx-crash-"));
const file = join(databaseDir, "runs.db");

const { promise: backupStarted, resolve: markBackupStarted } =
  Promise.withResolvers<void>();
// This backup never finishes: the process dies during it.
const backup = tool({
  name: "backup",
  description: "Back up the database.",
  run: () => {
    markBackupStarted();
    return new Promise<string>(() => {});
  },
});
const operator = agent({
  name: "operator",
  instructions: "Back up the database when asked.",
  tools: [backup],
});

let id = "";
{
  await using crashing = testRuntime({
    stores: sqlite(file),
    replies: [backup.calls()],
  });
  const run = await crashing.start(operator, "Back up now.");
  id = run.id;
  await backupStarted;
} // the crash

{
  await using recovering = testRuntime({
    stores: sqlite(file),
    replies: ["The backup was interrupted; please run it again."],
  });
  // This runtime did not start the run, so it is given the agent to go on
  // with.
  const run = recovering.open(operator, id);
  console.log((await run.state()).status.status); // "running"
  const { status } = await run.settled();

  console.log(status); // "completed"
  console.log(toolResults(await run.state()).map((result) => result.text)); // ["backup failed: intent.tools.run was in flight when its executor stopped"]
}

rmSync(databaseDir, { recursive: true });
