// A child run opens from its parent's input the way a root run opens from
// its trigger: `{ content, conversation }` appends the earlier turns, then
// `content`. A parent can therefore re-open a worker on a conversation a
// finished child had, and ask it to carry on. The cost is size: the earlier
// turns are copied into the parent's step input and again into the new
// child's log, so a long conversation is better summarized than re-sent.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { textOf } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  from,
  run,
} from "@corbits-experimental/core";

const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line tagline for what you are asked.",
});
const draft = defineWorkflow({
  id: "draft",
  steps: { write: run(writer, { input: from("input") }) },
});
// The same worker, opened on what the parent gives it.
const revise = defineWorkflow({
  id: "revise",
  steps: { write: run(writer, { input: from("input") }) },
});

await using runtime = createLocalRuntime({
  script: ["Boil water with sunshine, anywhere.", "Sun-boiled water."],
});

const first = await runtime.run(draft, { input: "A solar kettle." });
const firstChild = Object.values(first.state.children)[0];
const earlier = (await runtime.run(firstChild?.childRunId ?? "")).state;
const conversation = earlier.conversation.map((entry) => entry.turn);

const second = await runtime.run(revise, {
  input: { content: "Make it shorter.", conversation },
});
console.log(second.output); // {"write": "Sun-boiled water."}
const secondChild = Object.values(second.state.children)[0];
const reopened = (await runtime.run(secondChild?.childRunId ?? "")).state;
console.log(reopened.conversation.map((entry) => textOf(entry.turn))); // ["A solar kettle.", "Boil water with sunshine, anywhere.", "Make it shorter.", "Sun-boiled water."]
