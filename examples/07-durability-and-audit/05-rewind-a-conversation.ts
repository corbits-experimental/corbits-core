// Because a run is its log, the first part of a log is itself a run that
// has done exactly that much. `operator.fork` starts a new run whose log is
// the first `through` events of another run's log. The cut must fall where
// a group of events written together ends, for example just before an input.
// Here it falls just before the second message, so the copy hears a
// different message, and the original stays as it was.

import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const cook = agent({
  name: "cook",
  instructions: "Help the user decide what to cook. Be brief.",
  conversation: true,
});
await using app = testRuntime({
  replies: ["Pasta or rice?", "Tomato or pesto?", "Fried or risotto?"],
});

const chat = app.chat(cook);
await chat.send("Hello!");
const original = await chat.send("Pasta.");

// Events are numbered by `seq` from 1, so the index of the second message
// is the seq of the event just before it.
const events = await chat.run.log();
const through = events.findIndex((event) => event.kind === "input.message");
const forkId = await app.operator.fork(chat.id, { through });
// A chat with the id of a run that is there goes on with it.
const forked = await app.chat(cook, { runId: forkId }).send("Rice.");

console.log(through); // 7
console.log([original, forked]); // ["Tomato or pesto?", "Fried or risotto?"]
