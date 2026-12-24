// Two clocks a deployment sets. `startWithin` bounds how long a run's work
// may wait for a worker: here none lists the `gpu` pool, so the hub fails
// the review child `schedule-to-start-exceeded` once 200 ms pass, and the
// workflow fails with it, instead of waiting forever. `lingerMs` lets a
// worker keep a run's lease for a while after it comes to rest, so a
// conversation's next message is taken at once, under the same lease, with
// no new claim.

import { agent, memory, type } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { plan } from "@corbits-experimental/core/plan";
import { scripted } from "@corbits-experimental/core/testing";

const triage = plan({ name: "triage", input: type("string") }, (p) => ({
  review: p.run("review", { ref: "reviewer" }, p.input, {
    pool: "gpu",
    startWithin: "200ms",
  }),
}));
const cook = agent({
  name: "cook",
  instructions: "Help the user decide what to cook. Be brief.",
  conversation: true,
});

await using here = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: { main: { token: "ex", serves: ["*"] } },
});
await using working = worker({
  hub: here.url,
  token: "ex",
  uses: [triage, cook],
  inference: scripted(["Pasta or rice?", "Pesto it is."]),
  lingerMs: 1_000,
});

const app = connect({ hub: here.url, token: "op" });
const triaged = await app.start(triage, "Add pools.");
const { status } = await triaged.settled();
const [child] = Object.values((await triaged.state()).children);
console.log(status, child?.error?.code); // "failed schedule-to-start-exceeded"

const chat = app.chat(cook);
await chat.send("Hello!");
console.log(await chat.send("Pasta, with pesto.")); // "Pesto it is."
const leases = (await chat.run.log())
  .filter((event) => event.kind === "turn.appended")
  .map((event) => event.actor.lease);
console.log(new Set(leases).size); // 1
