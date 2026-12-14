// With `conversation: "open"` the agent does not complete after it answers.
// It waits for the next message instead. `runLocal` ran a run to its end,
// so here a runtime from `createLocalRuntime` stays open between steps:
// `start` begins a run, `send` adds the user's next message, and `run`
// works until the agent has answered it and waits again.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "cook",
  systemPrompt: "Help the user decide what to cook. Be brief.",
  conversation: "open",
});

await using runtime = createLocalRuntime({
  script: ["Hi! Pasta or rice?", "Tomato or pesto?", "Pesto it is."],
});

const { runId } = await runtime.run(agent, { input: "Hello!" });
await runtime.send(runId, "Pasta.");
await runtime.run(runId);
await runtime.send(runId, "Pesto.");
const { status, waitingOn, reply } = await runtime.run(runId);

console.log(status, waitingOn); // "running message"
console.log(reply); // "Pesto it is."
