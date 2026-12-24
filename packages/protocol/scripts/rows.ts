// The reference row runner: runs every pure row of the corpus
// against the reference's own functions, or against a testee process in any
// language (scripts/rows-testee.ts is the reference's), and prints the
// report: a header, one JSON line per row, and a summary by rule. Exits 1
// when a row fails.
// Each `--also` testee answers the rows whose subject those before it do
// not hold (also.ts).
// The scenarios go to the `--executor` testee (executor-rows.ts).
// Usage: bun run conformance:rows [--testee "<command>"] [--also "<command>"]... [--conversations "<command>"] [--executor "<command>"]

import { withAlso } from "./also.ts";
import { stdioTestee } from "./stdio-testee.ts";
import { conversations } from "./conversations.ts";
import { scenarioRows } from "./executor-rows.ts";
import { runReplayRows } from "../src/conformance/replay-rows.ts";
import { readManifest } from "../src/conformance/manifest.ts";
import { reportText } from "../src/conformance/report.ts";
import { referenceTestee, runRows } from "../src/conformance/rows.ts";

if (import.meta.main) {
  const args = process.argv.slice(2);
  const command = args[args.indexOf("--testee") + 1];
  const attached =
    args.includes("--testee") && command ? stdioTestee(command) : undefined;
  const first = attached?.testee ?? referenceTestee;
  const also = withAlso(first, args, stdioTestee);
  const lines = [
    ...(await runRows(also.testee)),
    ...(await runReplayRows(also.testee)),
    ...(await conversations(args)),
    ...(await scenarioRows(args, stdioTestee)),
  ];
  attached?.close();
  also.close();
  const header = {
    report: 1,
    corpus: { format: 1, protocol: readManifest().protocol },
    implementation: attached ? (command ?? "") : "typescript-reference",
    attachment: attached ? "stdio" : "in-process",
  } as const;
  process.stdout.write(reportText(header, lines));
  if (lines.some((line) => line.result === "fail")) process.exit(1);
}
