// A loop in a workflow is a loop. Here an agent shortens a tagline again
// and again until it is short enough. Each time round is a new child run,
// with its own place in the log, so after a crash the workflow goes on in
// the round it was in. Say how often it may go round: a model may never
// give what the loop waits for.

import { agent, Failed, run, type, workflow } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";

const editor = agent({
  name: "editor",
  instructions: "Shorten the tagline you are given. Reply with it alone.",
});

const shorten = workflow({
  name: "shorten",
  version: "1",
  input: type("string"),
  uses: [editor],
  *run(flow, tagline) {
    let input = tagline;
    for (let iterations = 1; iterations <= 5; iterations += 1) {
      const output = yield* flow.child(editor, input);
      if (output.split(" ").length <= 3) {
        return { shorten: { iterations, input, output } };
      }
      input = `Attempt ${iterations} was too long: ${output}`;
    }
    throw new Failed({ code: "too-long", message: "no short tagline in 5" });
  },
});

const output = await run(
  shorten,
  "Boil your water with nothing but sunshine.",
  {
    inference: scripted([
      "Boil water with sunshine.",
      "Water boiled by sunshine.",
      "Sun-boiled water.",
    ]),
  },
);
console.log(output); // {"shorten": {"iterations": 3, "input": "Attempt 2 was too long: Water boiled by sunshine.", "output": "Sun-boiled water."}}
