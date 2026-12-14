// Folds every golden log through the Go reducer and the TypeScript one and
// compares the states after every event. The Go tests check the same
// against states/<log>.jsonl; this check runs the reference itself, so it
// holds while those files are being rewritten.
//
//   bun spikes/go/check/check-golden.ts
import { deepStrictEqual } from "node:assert";
import { runState } from "../../../packages/protocol/src/index.ts";
import { goldenLogs } from "../../../packages/protocol/src/conformance/index.ts";

const spike = new URL("..", import.meta.url).pathname;

let failures = 0;
for (const [name, events] of Object.entries(goldenLogs)) {
  const input = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
  const proc = Bun.spawn(["go", "run", "./cmd/fold"], { cwd: spike, stdin: new Blob([input]), stderr: "inherit" });
  const goStates = (await new Response(proc.stdout).text()).trim().split("\n").map((l) => JSON.parse(l) as unknown);
  if ((await proc.exited) !== 0) {
    console.log(`${name}: the Go fold refused the log`);
    failures++;
    continue;
  }
  let state = runState.init();
  const differ: string[] = [];
  for (const [i, event] of events.entries()) {
    state = runState.reduce(state, event);
    try {
      deepStrictEqual(goStates[i], JSON.parse(JSON.stringify(state)));
    } catch {
      differ.push(`after seq ${event.seq} ${event.kind}\n  go: ${JSON.stringify(goStates[i])}\n  ts: ${JSON.stringify(state)}`);
    }
  }
  console.log(`${name}: ${events.length} states, ${differ.length === 0 ? "all equal" : `${differ.length} differ`}`);
  for (const d of differ.slice(0, 2)) console.log(`  ${d}`);
  failures += differ.length;
}
process.exit(failures === 0 ? 0 : 1);
