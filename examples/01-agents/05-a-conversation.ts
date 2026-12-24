// With `conversation: true` the agent does not complete after it answers.
// It waits for the next message instead. `run` ran an agent to its end, so
// here a runtime keeps the run open between messages. `chat` talks to one
// run: the first `send` begins it, and each one gives the agent's reply.
// `settled` says how the run stands once it waits for somebody outside.

import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const cook = agent({
  name: "cook",
  instructions: "Help the user decide what to cook. Be brief.",
  conversation: true,
});

await using app = testRuntime({
  replies: ["Hi! Pasta or rice?", "Tomato or pesto?", "Pesto it is."],
});

const chat = app.chat(cook);
await chat.send("Hello!");
await chat.send("Pasta.");
const reply = await chat.send("Pesto.");
const { status, waitingOn } = await chat.run.settled();

console.log(status, waitingOn); // "waiting message"
console.log(reply); // "Pesto it is."
