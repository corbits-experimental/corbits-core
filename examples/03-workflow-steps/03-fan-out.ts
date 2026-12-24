// `flow.all` starts several steps at the same time and waits for all of
// them. Here three reviewers read the same draft at once, each in its own
// child run. Given an object of steps, `flow.all` gives an object of what
// they gave, under the same keys. The editor is run with that object, so it
// starts after all three.

import { agent, refValue, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const reviewer = agent({
  name: "reviewer",
  instructions: "Review the draft you are given in one sentence.",
});
const editor = agent({
  name: "editor",
  instructions: "Weigh the reviews you are given; say publish or not.",
});

const review = workflow({
  name: "review",
  version: "1",
  input: type("string"),
  uses: [reviewer, editor],
  *run(flow, draft) {
    const reviews = yield* flow.all({
      facts: flow.child(reviewer, draft),
      legal: flow.child(reviewer, draft),
      style: flow.child(reviewer, draft),
    });
    const verdict = yield* flow.child(editor, reviews);
    return { ...reviews, verdict };
  },
});

await using app = testRuntime({
  // The reviewers start in the order they are written, so the first three
  // replies go to facts, legal and style in turn.
  replies: [
    "It takes two minutes.",
    "Fine.",
    "Too plain.",
    "Not yet: fix the facts.",
  ],
});
const run = await app.start(review, "Our kettle boils water in one minute.");

console.log(await run.output()); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain.", "verdict": "Not yet: fix the facts."}
// The log keeps what each child run was given.
const editorRun = Object.values((await run.state()).children).at(-1);
console.log(refValue(editorRun?.input)); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain."}
