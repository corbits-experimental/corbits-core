// A workflow can start a child it does not hold, named by its address: a
// ref, and the pool it runs in. Whoever serves that ref in that pool runs
// it. Here the triage workflow runs on one worker, and its review step
// names `reviewer` in the `gpu` pool, which the hub lets only the second
// worker serve. The first worker may serve every definition, yet it lists
// no pool, so it is never offered the child: a run in a pool goes only to a
// worker that lists that pool. A child is named so in a `plan`; a
// `workflow` function starts only what is in its `uses`.

import { agent, memory, type } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { plan } from "@corbits-experimental/core/plan";
import { scripted } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Review the change you are given in one line.",
});
const triage = plan({ name: "triage", input: type("string") }, (p) => ({
  review: p.run("review", { ref: "reviewer" }, p.input, { pool: "gpu" }),
}));
console.log(triage.directors); // []

await using here = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: {
    main: { token: "ex-main", serves: ["*"] },
    gpu: { token: "ex-gpu", serves: [reviewer], pools: ["gpu"] },
  },
});
await using main = worker({ hub: here.url, token: "ex-main", uses: [triage] });
await using gpuWorker = worker({
  hub: here.url,
  token: "ex-gpu",
  uses: [reviewer],
  inference: scripted(["Looks good."]),
});

const app = connect({ hub: here.url, token: "op" });
const triaged = await app.start(triage, "Add pools.");
console.log(await triaged.output()); // {"review": "Looks good."}

const [child] = Object.values((await triaged.state()).children);
console.log(child?.pool); // "gpu"
const childEvents = await app.open(child?.childRunId ?? "").log();
console.log(childEvents.at(-1)?.actor.executorId); // "gpu"
