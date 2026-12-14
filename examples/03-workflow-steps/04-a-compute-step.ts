// `compute` makes a step from a plain function. The function reads only the
// step's input, and what it returns is the step's output, kept in the log
// like any other step's. Here a writer drafts a tagline, a function counts
// its words, and a critic reads the tagline with its count. The workflow's
// `output` chooses what the run completes with, in place of every step's
// output.

import { runLocal } from "@corbits-experimental/core-local";
import { refValue } from "@corbits-experimental/core-protocol";
import {
  compute,
  defineAgent,
  defineWorkflow,
  from,
  object,
  run,
} from "@corbits-experimental/core";

const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line tagline for the product you are given.",
});
const critic = defineAgent({
  id: "critic",
  systemPrompt: "Say whether the tagline you are given is short enough.",
});

const workflow = defineWorkflow({
  id: "tagline",
  steps: {
    draft: run(writer),
    // The function must be pure. The log keeps what it returned, so a run
    // that resumes reads that answer and does not call the function again.
    measure: compute(
      (tagline: string) => ({ tagline, words: tagline.split(/\s+/u).length }),
      { after: ["draft"] },
    ),
    review: run(critic, { after: ["measure"] }),
  },
  output: object({
    tagline: from("steps.draft.output"),
    verdict: from("steps.review.output"),
  }),
});

const result = await runLocal(workflow, {
  input: "a solar kettle",
  script: ["Boil water with sunshine.", "Short enough."],
});

console.log(result.output); // {"tagline": "Boil water with sunshine.", "verdict": "Short enough."}
console.log(refValue(result.state.steps["measure"]?.output)); // {"tagline": "Boil water with sunshine.", "words": 4}
// The function runs inside the workflow, not as work sent outside it, so
// its step starts and completes with no event in between.
const eventKinds = result.events.map((event) => event.kind);
const measureStarted = result.events.findIndex(
  (event) => event.kind === "step.started" && event.data.stepId === "measure",
);
console.log(eventKinds.slice(measureStarted, measureStarted + 3)); // ["step.started", "step.completed", "step.started"]
