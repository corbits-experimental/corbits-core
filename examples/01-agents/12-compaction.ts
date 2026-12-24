// `compactAtTokens` keeps a long conversation short. When the tokens of one
// reply, in and out, reach that number, the agent asks the model to
// summarize the conversation so far. From then on the summary takes the
// place of the turns it covers. `says` is a scripted reply with more to it
// than its text: here the second one has a large token count, so it crosses
// the limit.

import { agent, textOf } from "@corbits-experimental/core";
import { says, testRuntime } from "@corbits-experimental/core/testing";

const cook = agent({
  name: "cook",
  instructions: "Help the user decide what to cook. Be brief.",
  conversation: true,
  compactAtTokens: 1000,
});

await using app = testRuntime({
  replies: [
    "Hi! Pasta or rice?",
    says("Tomato or pesto?", { usage: { input: 990, output: 10 } }),
    "The user wants pasta and is choosing a sauce.", // the summary
    "Pesto it is.",
  ],
});

const chat = app.chat(cook);
await chat.send("Hello!");
await chat.send("Pasta.");
await chat.send("Pesto.");

// The first four turns are now one summary. The model reads it as a user
// turn. The turns after it are unchanged.
const { conversation } = await chat.run.state();
console.log(conversation.map(({ turn }) => turn.role)); // ["user", "user", "assistant"]
console.log(conversation.map(({ turn }) => textOf(turn))); // ["Summary of the conversation so far:\nThe user wants pasta and is choosing a sauce.", "Pesto.", "Pesto it is."]
