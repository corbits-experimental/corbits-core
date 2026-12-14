// A step that fails can try again, and then hand its failure to another
// step. `retry` runs the step again after a short wait. When its last
// attempt has failed, `onFailure` names the step that handles the failure.
// That handler runs, and the run goes on without the failed step. A step
// that comes after the failed one is skipped (04-a-step-after-several).

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import { defineWorkflow, tool } from "@corbits-experimental/core";

let liveRateCalls = 0;
const liveRate = defineTool({
  name: "live_rate",
  handler: () => {
    liveRateCalls += 1;
    throw new Error("rates service is down");
  },
});
const cachedRate = defineTool({ name: "cached_rate", handler: () => "1.08" });

const workflow = defineWorkflow({
  id: "rate",
  steps: {
    live: tool("live_rate", {
      retry: { attempts: 3, backoffMs: 10 },
      onFailure: "cached",
    }),
    // A handler runs only when a failure is handed to it.
    cached: tool("cached_rate"),
  },
});

const result = await runLocal(workflow, {
  input: { pair: "EUR/USD" },
  tools: [liveRate, cachedRate],
});

console.log(liveRateCalls); // 3
console.log(result.status); // "completed"
console.log(result.output); // {"cached": "1.08"}
const liveStep = result.state.steps["live"];
console.log([liveStep?.phase, liveStep?.attempt, liveStep?.routedTo]); // ["routed", 3, "cached"]
console.log(liveStep?.error?.message); // "step live: tool live_rate answered with an error: rates service is down"
