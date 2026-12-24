// Two workers share one hub, and each holds different agents. Each worker
// claims only runs of what it `uses`, so a run of the greeter goes to the
// worker that has the greeter. Each worker also brings its own ports, here
// a model of its own. Each has its own token, and beside it the hub lists
// what that worker `serves`: the only runs it may touch. Every event's
// `actor` names the worker that appended it.

import { agent, memory } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";
import { scripted } from "@corbits-experimental/core/testing";

const greeter = agent({ name: "greeter", instructions: "Greet." });
const translator = agent({
  name: "translator",
  instructions: "Translate into French.",
});

await using here = hub({
  stores: memory(),
  operators: { op: { token: "op" } },
  workers: {
    "worker-en": { token: "ex-en", serves: [greeter] },
    "worker-fr": { token: "ex-fr", serves: [translator] },
  },
});
await using englishWorker = worker({
  hub: here.url,
  token: "ex-en",
  uses: [greeter],
  inference: scripted(["Hello!"]),
});
await using frenchWorker = worker({
  hub: here.url,
  token: "ex-fr",
  uses: [translator],
  inference: scripted(["Bonjour !"]),
});

const app = connect({ hub: here.url, token: "op" });
const greeted = await app.start(greeter, "Good morning.");
const translated = await app.start(translator, "Good morning.");
console.log(await greeted.output(), await translated.output()); // "Hello! Bonjour !"
console.log((await greeted.log()).at(-1)?.actor.executorId); // "worker-en"
console.log((await translated.log()).at(-1)?.actor.executorId); // "worker-fr"
