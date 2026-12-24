// A workflow is a function, and each thing it does is a step. `flow.child`
// is the step that runs an agent, as a child run: a run of its own, started
// by the workflow's run. `yield*` waits for what the agent answers. That is
// an ordinary value, so the next step can take it as its input. `uses`
// lists what the workflow runs, and `return` says what it gives.

import { agent, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});
const translator = agent({
  name: "translator",
  instructions: "Translate the text you are given into French.",
});

const tagline = workflow({
  name: "tagline",
  version: "1",
  input: type({ product: "string", launch: "string" }),
  uses: [writer, translator],
  *run(flow, { product }) {
    const draft = yield* flow.child(writer, product);
    const translate = yield* flow.child(translator, draft);
    return { draft, translate };
  },
});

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
