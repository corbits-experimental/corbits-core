// Between two steps, a workflow computes in plain code. Here a writer
// drafts a tagline, the function counts its words, and a critic reads the
// tagline with its count. The count is no step and is not in the log. After
// a crash the function runs again from its top: the draft comes from the
// log, and the words are counted again. So plain code must be pure, giving
// the same result each time. What varies, or costs much, belongs in a tool,
// whose result the log keeps.

import {
  agent,
  ofKind,
  refValue,
  type,
  workflow,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});
const critic = agent({
  name: "critic",
  instructions: "Say whether the tagline you are given is short enough.",
});

const review = workflow({
  name: "tagline",
  version: "1",
  input: type("string"),
  uses: [writer, critic],
  *run(flow, product) {
    const tagline = yield* flow.child(writer, product);
    const words = tagline.split(/\s+/u).length;
    const verdict = yield* flow.child(critic, { tagline, words });
    return { tagline, verdict };
  },
});

await using app = testRuntime({
  replies: ["Boil water with sunshine.", "Short enough."],
});
const run = await app.start(review, "a solar kettle");

console.log(await run.output()); // {"tagline": "Boil water with sunshine.", "verdict": "Short enough."}
const criticRun = Object.values((await run.state()).children).at(-1);
console.log(refValue(criticRun?.input)); // {"tagline": "Boil water with sunshine.", "words": 4}
// The log has a step for each agent, and none for the count.
const stepsStarted = ofKind(await run.log(), "step.started");
console.log(stepsStarted.map((event) => event.data.stepId)); // ["writer", "critic"]
