// Where a child runs can be read from the run's input as the step starts.
// A pool written in the plan is fixed, so nothing is asked. A pool read at
// run time is asked of `access` first, with the word
// `director:<ref>@<pool>`: allow starts the child, ask holds the step
// behind an approval, and deny fails the step with `access-denied`. Had
// the step declared `pools: [...]`, a pool among them would ask nothing
// and any other would fail with `pool-not-declared`. One node runs every
// pool, so here the pool is recorded and the child runs alongside.

import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { agent, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Review the change you are given in one line.",
});
const Change = type({ change: "string", region: "string" });
const review = plan({ name: "review", input: Change }, (p) => ({
  review: p.run("review", { ref: "reviewer" }, p.input.change, {
    pool: p.input.region,
  }),
}));

await using app = testRuntime({
  uses: [reviewer],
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
  replies: ["Looks good.", "Fine for the US."],
});

const eu = await app.start(review, { change: "Add pools.", region: "eu" });
console.log(await eu.output()); // {"review": "Looks good."}

const us = await app.start(review, { change: "Add pools.", region: "us" });
const gate = await us.gate("review");
console.log(gate.type, gate.name, gate.reason); // "approval review The change leaves the EU."
await gate.approve({ principal: "pat" });
console.log(await us.output()); // {"review": "Fine for the US."}

const ap = await app.start(review, { change: "Add pools.", region: "ap" });
const { status, error } = await ap.settled();
console.log(status, error?.code); // "failed access-denied"
console.log(error?.message); // "step review: access denies director:reviewer@ap"
