// A skip is an event in the log, so a reader needs nothing but the
// protocol to learn what a run did and did not do. `step.skipped` says
// which steps will never run, and its `by` says which step left them
// nothing to run on. Only a workflow that is data has steps to skip: in a
// workflow function an `if` that is not taken leaves nothing in the log. So
// this one is written with `plan`. As in 02-replay-from-a-file, the first
// half writes a run to a jsonl log store, and the second half reads the
// file back with only @corbits-experimental/core-protocol.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { memory, run, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import {
  ofKind,
  parseLog,
  runState,
} from "@corbits-experimental/core-protocol";

const logDir = mkdtempSync(join(tmpdir(), "intx-skip-"));
const order = plan(
  { name: "order", input: type({ amount: "number" }) },
  (p) => {
    const check = p.compute("check", p.input.amount, (amount) => amount > 100);
    const review = p.compute("review", null, () => "looked at", {
      when: check,
    });
    // It reads what the review gives, so it is skipped with it.
    p.compute("notify", review, (verdict) => `told the team: ${verdict}`);
    return p.compute("ship", null, () => "shipped", { after: [check] });
  },
);
await run(
  order,
  { amount: 20 },
  {
    runId: "small",
    stores: { ...memory(), logStore: createLogStoreJsonl({ dir: logDir }) },
  },
);

// From here on, the code uses only the file and @corbits-experimental/core-protocol.
const file = join(logDir, "small", "log.jsonl");
const parsed = parseLog(readFileSync(file, "utf8"));
if (!parsed.ok) throw new Error(parsed.issues.join("; "));
const events = parsed.value;
const state = runState.fold(events);

console.log(state.status.status); // "completed"
const stepPhases = Object.values(state.steps).map(
  (step) => `${step.stepId} ${step.phase}`,
);
console.log(stepPhases); // ["check completed", "review skipped", "ship completed", "notify skipped"]
const skippedSteps = ofKind(events, "step.skipped").map((event) => event.data);
console.log(skippedSteps); // [{"stepId": "review"}, {"stepId": "notify", "by": "review"}]

rmSync(logDir, { recursive: true });
