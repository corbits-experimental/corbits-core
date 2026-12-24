// `operator.directors()` says what this hub process heard from the workers
// that claim on it: what each may serve and in which pools, the
// definitions its last claim named, and why a claim was refused. Each hub
// process answers from its own memory, so behind several, ask each. An
// operator may ask, and so may a worker trusted with every run; one
// confined to some definitions is refused, since the answer names runs and
// workers it cannot see.

import { agent, memory } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { scripted } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Review the change you are given in one line.",
});

await using here = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: { gpu: { token: "ex-gpu", serves: [reviewer], pools: ["gpu"] } },
});
await using working = worker({
  hub: here.url,
  token: "ex-gpu",
  uses: [reviewer],
  inference: scripted(["Looks good."]),
});

const app = connect({ hub: here.url, token: "op" });
const run = await app.start(reviewer, "Add pools.", { pool: "gpu" });
await run.output();

const { executors } = await app.operator.directors();
const [gpu] = executors;
console.log(gpu?.executorId); // "gpu"
console.log(gpu?.pools); // ["gpu"]
console.log(gpu?.directors?.map((director) => director.ref)); // ["reviewer"]
console.log(gpu?.refusals); // []

const confined = connect({ hub: here.url, token: "ex-gpu" });
const refused = await confined.operator.directors().catch((e: Error) => e);
console.log(refused instanceof Error && refused.message); // "an executor that reaches only the runs it serves may not list who serves what: call it as an operator, or with a credential that serves * and has no scope"
