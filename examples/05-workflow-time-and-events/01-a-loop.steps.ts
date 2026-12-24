// The loop of 01-a-loop as a step. `p.loop` runs an agent again and again,
// each time as a new child run, until `while` gives false. `carry` makes
// the input for the next time round from the last one. Both get
// `{ input, output, iteration }` and may only compute: they run again
// whenever the run is read.

import { agent, run, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { scripted } from "@corbits-experimental/core/testing";

const editor = agent({
  name: "editor",
  instructions: "Shorten the tagline you are given. Reply with it alone.",
});

const shorten = plan({ name: "shorten", input: type("string") }, (p) => ({
  shorten: p.loop("shorten", editor, p.input, {
    while: ({ output }) => output.split(" ").length > 3,
    carry: ({ output, iteration }) =>
      `Attempt ${iteration} was too long: ${output}`,
    maxIterations: 5,
  }),
}));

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
