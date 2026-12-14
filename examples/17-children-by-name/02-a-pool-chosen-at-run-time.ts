// Where a child runs can be read from the run's input as the step starts.
// A pool written in the definition is fixed, so nothing is asked. A pool
// read at run time is asked of the access port first, with the word
// `director:<ref>@<pool>`: allow starts the child, ask holds the step
// behind an approval, and deny fails the step with `access-denied`. Had
// the step declared `pools: [...]`, a pool among them would ask nothing
// and any other would fail with `pool-not-declared`. One node runs every
// pool, so here the pool is recorded and the child runs alongside.

import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import {
  defineAgent,
  defineWorkflow,
  from,
  run,
} from "@corbits-experimental/core";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Review the change you are given in one line.",
});
const review = defineWorkflow({
  id: "review",
  steps: {
    review: run(
      { ref: "reviewer" },
      { input: from("input.change"), pool: from("input.region") },
    ),
  },
});

await using runtime = createLocalRuntime({
  directors: [reviewer],
  ports: {
    access: createAccessStatic({
      rules: [
        { action: "director:reviewer@eu", resource: "*", decision: "allow" },
        {
          action: "director:reviewer@us",
          resource: "*",
          decision: "ask",
          reason: "The change leaves the EU.",
        },
      ],
    }),
  },
  script: ["Looks good.", "Fine for the US."],
});

const eu = await runtime.run(review, {
  input: { change: "Add pools.", region: "eu" },
});
console.log(eu.output); // {"review": "Looks good."}

const us = await runtime.run(review, {
  input: { change: "Add pools.", region: "us" },
});
const [gate] = us.gates;
console.log(gate?.type, gate?.stepId, gate?.reason); // "approval review The change leaves the EU."
await runtime.answer(gate, { decision: "approved", principal: "pat" });
console.log((await runtime.run(us.runId)).output); // {"review": "Fine for the US."}

const ap = await runtime.run(review, {
  input: { change: "Add pools.", region: "ap" },
});
console.log(ap.status, ap.error?.code); // "failed access-denied"
console.log(ap.error?.message); // "step review: access denies director:reviewer@ap"
