// Steps that do not read each other's output start at the same time. Here
// three reviewers read the same draft at once, each in its own child run. A
// fourth step reads all three replies, so it starts after all of them. Its
// input is an `object` selector, which builds one value from several
// selectors, here one key for each reply.

import { runLocal } from "@corbits-experimental/core-local";
import { refValue } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  from,
  object,
  run,
} from "@corbits-experimental/core";

const reviewer = defineAgent({
  id: "reviewer",
  systemPrompt: "Review the draft you are given in one sentence.",
});
const editor = defineAgent({
  id: "editor",
  systemPrompt: "Weigh the reviews you are given; say publish or not.",
});

const workflow = defineWorkflow({
  id: "review",
  steps: {
    style: run(reviewer),
    facts: run(reviewer),
    legal: run(reviewer),
    verdict: run(editor, {
      input: object({
        style: from("steps.style.output"),
        facts: from("steps.facts.output"),
        legal: from("steps.legal.output"),
      }),
    }),
  },
});

const result = await runLocal(workflow, {
  input: "Our kettle boils water in one minute.",
  // The reviewers start in step-id order, so the first three replies go to
  // facts, legal and style in turn.
  script: [
    "It takes two minutes.",
    "Fine.",
    "Too plain.",
    "Not yet: fix the facts.",
  ],
});

console.log(result.output); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain.", "verdict": "Not yet: fix the facts."}
console.log(refValue(result.state.steps["verdict"]?.input)); // {"facts": "It takes two minutes.", "legal": "Fine.", "style": "Too plain."}
