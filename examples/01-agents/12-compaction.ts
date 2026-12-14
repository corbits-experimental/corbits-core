// `compactAtTokens` keeps a long conversation short. When the tokens of one
// reply, in and out, reach that number, the agent asks the model to
// summarize the conversation so far. From then on the summary takes the
// place of the turns it covers. Here the second reply is scripted with a
// large token count, so it crosses the limit.

import { createLocalRuntime, say } from "@corbits-experimental/core-local";
import { textOf } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "cook",
  systemPrompt: "Help the user decide what to cook. Be brief.",
  conversation: "open",
  compactAtTokens: 1000,
});

await using runtime = createLocalRuntime({
  script: [
    "Hi! Pasta or rice?",
    say("Tomato or pesto?", { usage: { input: 990, output: 10 } }),
    "The user wants pasta and is choosing a sauce.", // the summary
    "Pesto it is.",
  ],
});

const { runId } = await runtime.run(agent, { input: "Hello!" });
await runtime.send(runId, "Pasta.");
await runtime.run(runId);
await runtime.send(runId, "Pesto.");
const { state } = await runtime.run(runId);

// The first four turns are now one summary. The model reads it as a user
// turn. The turns after it are unchanged.
console.log(state.conversation.map(({ turn }) => turn.role)); // ["user", "user", "assistant"]
console.log(state.conversation.map(({ turn }) => textOf(turn))); // ["Summary of the conversation so far:\nThe user wants pasta and is choosing a sauce.", "Pesto.", "Pesto it is."]
