// In a plan, `when` makes a step conditional. When the step is ready to
// start, its `when` is read. If it is false, the step does not run: the log
// records `step.skipped`, and the run goes on without the step.

import { agent, ofKind, type } from "@corbits-experimental/core";
import { is, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const writer = agent({
  name: "writer",
  instructions: "Write a one-line notice for the news you are given.",
});
const translator = agent({
  name: "translator",
  instructions: "Translate the text you are given into French.",
});

const notice = plan(
  { name: "notice", input: type({ news: "string", language: "string" }) },
  (p) => {
    const draft = p.run("draft", writer, p.input.news);
    // `is` compares a reference with a value once the run is there. A plain
    // `===` would compare the reference itself, while the plan is written.
    p.run("translate", translator, draft, {
      when: is(p.input.language, "fr"),
    });
  },
);

await using app = testRuntime({
  replies: ["Closed Friday.", "Closed Friday.", "Fermé vendredi."],
});
const news = "The shop closes on Friday.";

const english = await app.start(notice, { news, language: "en" });
console.log(await english.output()); // {"draft": "Closed Friday."}
console.log((await english.state()).steps["translate"]); // {"stepId": "translate", "phase": "skipped", "attempt": 0, "settledSeq": 7}
const skippedSteps = ofKind(await english.log(), "step.skipped");
console.log(skippedSteps.map((event) => event.data)); // [{"stepId": "translate"}]

const french = await app.start(notice, { news, language: "fr" });
console.log(await french.output()); // {"draft": "Closed Friday.", "translate": "Fermé vendredi."}
