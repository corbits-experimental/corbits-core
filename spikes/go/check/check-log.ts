// Feeds the logs this Go executor writes to the TypeScript reference:
// parseEvent, validateTransition and the runState fold, and compares the
// reference's state after every event with the one the Go reducer folds.
//
//   bun spikes/go/check/check-log.ts
//
// The package is imported by path: a script outside the workspaces cannot
// resolve @corbits-experimental/core-protocol by name.
import { deepStrictEqual } from "node:assert";
import { parseEvent, runState, validateTransition } from "../../../packages/protocol/src/index.ts";

const spike = new URL("..", import.meta.url).pathname;

async function goLines(args: string[]): Promise<string[]> {
  const proc = Bun.spawn(["go", "run", "./cmd/weatherlog", ...args], { cwd: spike, stderr: "inherit" });
  const text = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error(`go run ${args.join(" ")} failed`);
  return text.trim().split("\n");
}

let failures = 0;
for (const scenario of ["weather", "recovery", "cancel"]) {
  const lines = await goLines(["-scenario", scenario]);
  const goStates = (await goLines(["-scenario", scenario, "-states"])).map((l) => JSON.parse(l) as unknown);
  const problems: string[] = [];
  let state = runState.init();
  for (const [i, line] of lines.entries()) {
    const parsed = parseEvent(JSON.parse(line));
    if (!parsed.ok) {
      problems.push(`parseEvent refused ${line.slice(0, 80)}: ${parsed.issues.join("; ")}`);
      break;
    }
    const verdict = validateTransition(state, parsed.value);
    if (!verdict.ok) problems.push(`seq ${parsed.value.seq} ${parsed.value.kind}: ${verdict.error.message}`);
    state = runState.reduce(state, parsed.value);
    const tsState: unknown = JSON.parse(JSON.stringify(state));
    try {
      deepStrictEqual(goStates[i], tsState);
    } catch {
      problems.push(`states differ after seq ${parsed.value.seq}\n  go: ${JSON.stringify(goStates[i])}\n  ts: ${JSON.stringify(tsState)}`);
    }
  }
  const verdict = problems.length === 0 ? "all parse, all legal, every state equal" : "FAILED";
  console.log(`${scenario}: ${lines.length} events, ${verdict}; run ${state.status.status}`);
  for (const p of problems) console.log(`  ${p}`);
  failures += problems.length;
}
process.exit(failures === 0 ? 0 : 1);
