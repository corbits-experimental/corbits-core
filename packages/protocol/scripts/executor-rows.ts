// The scenarios half of `bun run conformance:rows` (spec: scenario.row): each scenario asked of an executor testee,
// an executor given a scripted world, spawned from `--executor
// "<command>"` (tests/executor/src/scenario-testee.ts is the reference's).
// This package holds no executor, so without one every scenario is skipped.

import type { ReportLine } from "../src/conformance/report.ts";
import type { Testee } from "../src/conformance/rows.ts";
import { runScenarioRows } from "../src/conformance/scenario-rows.ts";

export async function scenarioRows(
  args: readonly string[],
  spawn: (command: string) => { testee: Testee; close(): void },
): Promise<ReportLine[]> {
  const at = args.indexOf("--executor");
  const command = at >= 0 ? args[at + 1] : undefined;
  if (command === undefined) {
    return runScenarioRows(() => ({ unsupported: "no --executor testee" }));
  }
  const attached = spawn(command);
  try {
    return await runScenarioRows(attached.testee);
  } finally {
    attached.close();
  }
}
