// A hub and a worker, in one process for the example. The hub keeps the
// runs, here in sqlite, and serves them over HTTP. The worker claims work
// from the hub and runs the agent. Everything else goes through `connect`,
// which has the calls a runtime has: start a run, wait for its gate,
// approve the call it waits on, and read who answered. Each caller shows a
// token: one of `operators` for people and apps, one of `workers` for
// workers.

import { agent, tool } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { sqlite } from "@corbits-experimental/core/sqlite";
import { scripted } from "@corbits-experimental/core/testing";
import { answers } from "@corbits-experimental/core-protocol";

const deploy = tool({
  name: "deploy",
  description: "Deploy the site.",
  approve: true,
  run: () => "Deployed v42.",
});
const deployer = agent({
  name: "deployer",
  instructions: "Deploy when asked.",
  tools: [deploy],
});

await using here = hub({
  stores: sqlite(":memory:"),
  // Who may call the hub, by name. A worker's entry also lists the agents
  // and workflows whose runs it serves.
  operators: { pat: { token: "op" } },
  workers: { worker: { token: "ex", serves: [deployer] } },
});
await using deployWorker = worker({
  hub: here.url,
  token: "ex",
  uses: [deployer],
  inference: scripted([deploy.calls(), "Deployed v42."]),
});

const app = connect({ hub: here.url, token: "op" });
const run = await app.start(deployer, "Ship it.");
const deployGate = await run.gate("deploy");
console.log(deployGate.type, deployGate.call?.tool); // "approval deploy"
await deployGate.approve();

const finished = await run.settled();
console.log(finished.status, finished.output); // "completed Deployed v42."
// The hub takes who answered from the token: "pat" is the name that the
// operator's token was given under.
console.log(answers(await run.log())[0]?.answer.principal); // "pat"
