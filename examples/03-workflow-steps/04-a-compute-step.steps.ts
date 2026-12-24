// In a plan, a reference has no value to compute with, so computing is a
// step of its own. `p.compute` takes what the function reads and the
// function. What the function returns is the step's output, kept in the log
// like any other step's. What the plan returns is what the run completes
// with, in place of every step's output.

import { agent, refValue, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});
const critic = agent({
  name: "critic",
  instructions: "Say whether the tagline you are given is short enough.",
});

const review = plan({ name: "tagline", input: type("string") }, (p) => {
  const draft = p.run("draft", writer, p.input);
  // The function must be pure, and may use nothing but what it is given.
  const measure = p.compute("measure", draft, (tagline) => ({
    tagline,
    words: tagline.split(/\s+/u).length,
  }));
  const verdict = p.run("review", critic, measure);
  return { tagline: draft, verdict };
});

await using app = testRuntime({
  replies: ["Boil water with sunshine.", "Short enough."],
});
const run = await app.start(review, "a solar kettle");

console.log(await run.output()); // {"tagline": "Boil water with sunshine.", "verdict": "Short enough."}
const { steps } = await run.state();
console.log(refValue(steps["measure"]?.output)); // {"tagline": "Boil water with sunshine.", "words": 4}
// The function runs inside the workflow, not as work sent outside it, so
// its step starts and completes with no event in between.
const events = await run.log();
const measureStarted = events.findIndex(
  (event) => event.kind === "step.started" && event.data.stepId === "measure",
);
const eventKinds = events.map((event) => event.kind);
console.log(eventKinds.slice(measureStarted, measureStarted + 3)); // ["step.started", "step.completed", "step.started"]
