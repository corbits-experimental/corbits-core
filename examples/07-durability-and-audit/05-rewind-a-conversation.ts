// Because a run is its log, the first part of a log is itself a run that
// has done exactly that much. `fork` starts a new run whose log is the
// first `through` events of another run's log. The cut must fall where a
// group of events written together ends, for example just before an input.
// Here it falls just before the second message, so the copy hears a
// different message, and the original stays as it was.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "cook",
  systemPrompt: "Help the user decide what to cook. Be brief.",
  conversation: "open",
});
await using runtime = createLocalRuntime({
  script: ["Pasta or rice?", "Tomato or pesto?", "Fried or risotto?"],
});

const { runId } = await runtime.run(agent, { input: "Hello!" });
await runtime.send(runId, "Pasta.");
const original = await runtime.run(runId);

// Events are numbered by `seq` from 1, so the index of the second message
// is the seq of the event just before it.
const events = await runtime.events(runId);
const through = events.findIndex((event) => event.kind === "input.message");
const forkId = await runtime.fork(runId, { through });
await runtime.send(forkId, "Rice.");
const forked = await runtime.run(forkId);

console.log(through); // 9
console.log([original.reply, forked.reply]); // ["Tomato or pesto?", "Fried or risotto?"]
