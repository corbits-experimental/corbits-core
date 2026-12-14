// A skip is an event in the log, so a reader needs nothing but the
// protocol to learn what a run did and did not do. `step.skipped` says
// which steps will never run, and its `by` says which step left them
// nothing to run on. As in 02-replay-from-a-file, the first half writes a
// run to a jsonl log store, and the second half reads the file back with
// only @corbits-experimental/core-protocol.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { runLocal } from "@corbits-experimental/core-local";
import {
  ofKind,
  parseLog,
  runState,
} from "@corbits-experimental/core-protocol";
import { compute, defineWorkflow, from } from "@corbits-experimental/core";

const logDir = mkdtempSync(join(tmpdir(), "intx-skip-"));
const workflow = defineWorkflow({
  id: "order",
  steps: {
    check: compute((order: { amount: number }) => order.amount > 100),
    review: compute(() => "looked at", { when: from("steps.check.output") }),
    notify: compute(() => "told the team", { after: ["review"] }),
    ship: compute(() => "shipped", { after: ["check"] }),
  },
});
const { runId } = await runLocal(workflow, {
  input: { amount: 20 },
  ports: { logStore: createLogStoreJsonl({ dir: logDir }) },
});

// From here on, the code uses only the file and @corbits-experimental/core-protocol.
const parsed = parseLog(readFileSync(join(logDir, runId, "log.jsonl"), "utf8"));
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
