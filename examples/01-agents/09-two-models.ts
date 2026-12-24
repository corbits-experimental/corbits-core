// Two models in one runtime. Each agent names the model that answers it. In
// an app that is `anthropic(..)` or `openai(..)`, say a small model for the
// triager and a large one for the writer. Here both are only names, and
// `replies` stands in for the two: as a function it hears what is asked and
// of which model, and answers for that one.

import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const triager = agent({
  name: "triager",
  instructions: "Label the ticket: bug, question or idea. One word.",
  model: { sourceId: "fast" },
});
const writer = agent({
  name: "writer",
  instructions: "Draft a friendly reply to the ticket.",
  model: { sourceId: "smart" },
});

await using app = testRuntime({
  replies: ({ source }) =>
    source.sourceId === "fast" ? "bug" : "Sorry! A fix is coming.",
});

const ticket = "The export button does nothing.";
const triage = await app.start(triager, ticket);
const draft = await app.start(writer, ticket);

console.log(await triage.output()); // "bug"
console.log(await draft.output()); // "Sorry! A fix is coming."
const { usage } = await draft.state();
console.log(usage.bySource.map((row) => row.sourceId)); // ["smart"]
