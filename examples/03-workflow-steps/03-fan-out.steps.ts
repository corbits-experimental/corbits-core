// The same workflow as a plan. Nothing says that the reviews run at the
// same time: steps that do not read each other's output just do. The fourth
// step is given an object with a reference to each review, so it starts
// after all three.

import { agent, refValue, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Review the draft you are given in one sentence.",
});
const editor = agent({
  name: "editor",
  instructions: "Weigh the reviews you are given; say publish or not.",
});

const review = plan({ name: "review", input: type("string") }, (p) => {
  const style = p.run("style", reviewer, p.input);
  const facts = p.run("facts", reviewer, p.input);
  const legal = p.run("legal", reviewer, p.input);
  p.run("verdict", editor, { style, facts, legal });
});

await using app = testRuntime({
  // The reviewers start in the order of their step ids, whatever the order
  // they are written in, so the first three replies go to facts, legal and
  // style in turn.
  replies: [
    "It takes two minutes.",
    "Fine.",
    "Too plain.",
    "Not yet: fix the facts.",
  ],
});
const run = await app.start(review, "Our kettle boils water in one minute.");

console.log(await run.output()); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain.", "verdict": "Not yet: fix the facts."}
const { steps } = await run.state();
console.log(refValue(steps["verdict"]?.input)); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain."}
