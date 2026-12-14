// `loop` runs an agent again and again, each time as a new child run, until
// `while` reads false. `carry` makes the input for the next time round from
// the last one. Both functions get `{ input, output, iteration }`. Like the
// function of a compute step (03-workflow-steps/04-a-compute-step), they
// must be pure, because the log keeps what they return.

import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent, defineWorkflow, loop } from "@corbits-experimental/core";

const editor = defineAgent({
  id: "editor",
  systemPrompt: "Shorten the tagline you are given. Reply with it alone.",
});

const workflow = defineWorkflow({
  id: "shorten",
  steps: {
    shorten: loop(editor, {
      while: ({ output }) => String(output).split(" ").length > 3,
      carry: ({ output, iteration }) =>
        `Attempt ${iteration} was too long: ${String(output)}`,
      maxIterations: 5,
    }),
  },
});

const result = await runLocal(workflow, {
  input: "Boil your water with nothing but sunshine.",
  script: [
    "Boil water with sunshine.",
    "Water boiled by sunshine.",
    "Sun-boiled water.",
  ],
});

console.log(result.output); // {"shorten": {"iterations": 3, "input": "Attempt 2 was too long: Water boiled by sunshine.", "output": "Sun-boiled water."}}
