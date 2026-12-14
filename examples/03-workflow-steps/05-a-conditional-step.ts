// `when` makes a step conditional. When the step is ready to start, its
// `when` is read, and it must read true or false. If it reads false, the
// step does not run: the log records `step.skipped`, and the run goes on
// without the step.

import { runLocal } from "@corbits-experimental/core-local";
import { ofKind } from "@corbits-experimental/core-protocol";
import {
  defineAgent,
  defineWorkflow,
  equals,
  from,
  literal,
  run,
} from "@corbits-experimental/core";

const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line notice for the news you are given.",
});
const translator = defineAgent({
  id: "translator",
  systemPrompt: "Translate the text you are given into French.",
});

const workflow = defineWorkflow({
  id: "notice",
  steps: {
    draft: run(writer, { input: from("input.news") }),
    translate: run(translator, {
      after: ["draft"],
      // `equals` reads true when its two operands are the same JSON.
      // `literal` is a value written in place.
      when: equals(from("input.language"), literal("fr")),
    }),
  },
});

const english = await runLocal(workflow, {
  input: { news: "The shop closes on Friday.", language: "en" },
  script: ["Closed Friday."],
});
console.log(english.output); // {"draft": "Closed Friday."}
console.log(english.state.steps["translate"]); // {"stepId": "translate", "phase": "skipped", "attempt": 0}
const skippedSteps = ofKind(english.events, "step.skipped").map(
  (event) => event.data,
);
console.log(skippedSteps); // [{"stepId": "translate"}]

const french = await runLocal(workflow, {
  input: { news: "The shop closes on Friday.", language: "fr" },
  script: ["Closed Friday.", "Fermé vendredi."],
});
console.log(french.output); // {"draft": "Closed Friday.", "translate": "Fermé vendredi."}
