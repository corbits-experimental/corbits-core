// The same workflow as a plan: a workflow of steps that is data, to draw or
// to store. `p.run` adds a step that runs an agent, and its first argument
// is the step's id. Nothing runs while the plan is written, so a step gives
// a reference, not a value. `p.input.product` is a reference too, to part
// of the workflow's input. A step that takes a reference waits for the step
// it refers to. A plan that returns nothing gives every step's output,
// under its step id.

import { agent, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});
const translator = agent({
  name: "translator",
  instructions: "Translate the text you are given into French.",
});

const tagline = plan(
  { name: "tagline", input: type({ product: "string", launch: "string" }) },
  (p) => {
    const draft = p.run("draft", writer, p.input.product);
    p.run("translate", translator, draft);
  },
);

await using app = testRuntime({
  // One scripted model answers both agents, in the order the steps run.
  replies: ["Boil water with sunshine.", "L'eau bout au soleil."],
});
const run = await app.start(tagline, {
  product: "a solar kettle",
  launch: "May",
});

const { status, output } = await run.settled();
console.log(status); // "completed"
console.log(output); // {"draft": "Boil water with sunshine.", "translate": "L'eau bout au soleil."}
const childRuns = Object.values((await run.state()).children);
console.log(childRuns.map((childRun) => childRun.directorRef)); // ["writer", "translator"]
