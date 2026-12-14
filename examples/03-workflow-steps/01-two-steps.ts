// A workflow runs agents as its steps, and each step has an id. `run` makes
// a step that runs an agent as a child run: a run of its own, started by
// the workflow's run. A step's `input` is a selector, which names what the
// step reads. `from` selects part of the workflow's input or an earlier
// step's output. A step with no `input` reads the output of the one step it
// comes `after`. The workflow's output holds every step's output under its
// step id.

import { runLocal } from "@corbits-experimental/core-local";
import {
  defineAgent,
  defineWorkflow,
  from,
  run,
} from "@corbits-experimental/core";

const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line tagline for the product you are given.",
});
const translator = defineAgent({
  id: "translator",
  systemPrompt: "Translate the text you are given into French.",
});

const workflow = defineWorkflow({
  id: "tagline",
  steps: {
    draft: run(writer, { input: from("input.product") }),
    translate: run(translator, { after: ["draft"] }),
  },
});

const result = await runLocal(workflow, {
  input: { product: "a solar kettle", launch: "May" },
  // One scripted model answers both agents, in the order the steps run.
  script: ["Boil water with sunshine.", "L'eau bout au soleil."],
});

console.log(result.status); // "completed"
console.log(result.output); // {"draft": "Boil water with sunshine.", "translate": "L'eau bout au soleil."}
const childRuns = Object.values(result.state.children);
console.log(childRuns.map((childRun) => childRun.directorRef)); // ["writer", "translator"]
