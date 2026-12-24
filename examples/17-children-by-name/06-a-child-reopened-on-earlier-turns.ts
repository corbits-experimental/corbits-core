// A child run opens from its parent's input the way a root run opens from
// its own: `{ content, conversation }` appends the earlier turns, then
// `content`. A parent can therefore re-open a worker on a conversation a
// finished child had, and ask it to carry on. The cost is size: the earlier
// turns are copied into the parent's step input and again into the new
// child's log, so a long conversation is better summarized than re-sent.

import { agent, textOf, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for what you are asked.",
});
const draft = workflow({
  name: "draft",
  version: "1",
  input: type("string"),
  uses: [writer],
  *run(flow, ask) {
    return { write: yield* flow.child(writer, ask) };
  },
});
// The same writer, opened on what the parent gives it.
const revise = workflow({
  name: "revise",
  version: "1",
  input: type({ content: "string", conversation: "object[]" }),
  uses: [writer],
  *run(flow, ask) {
    return { write: yield* flow.child(writer, ask) };
  },
});

await using app = testRuntime({
  replies: ["Boil water with sunshine, anywhere.", "Sun-boiled water."],
});

const first = await app.start(draft, "A solar kettle.");
await first.output();
const [firstChild] = Object.values((await first.state()).children);
const earlier = await app.open(firstChild?.childRunId ?? "").state();
const conversation = earlier.conversation.map((entry) => entry.turn);

const second = await app.start(revise, {
  content: "Make it shorter.",
  conversation,
});
console.log(await second.output()); // {"write": "Sun-boiled water."}
const [secondChild] = Object.values((await second.state()).children);
const reopened = await app.open(secondChild?.childRunId ?? "").state();
console.log(reopened.conversation.map((entry) => textOf(entry.turn))); // ["A solar kettle.", "Boil water with sunshine, anywhere.", "Make it shorter.", "Sun-boiled water."]
