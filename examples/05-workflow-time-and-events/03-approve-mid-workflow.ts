// A person in the middle of a workflow. `flow.ask` opens a gate and waits
// there, for a minute or a month, and gives the person's answer. The
// lines after it go on from there. Where a yes or a no is enough, use
// `flow.approve`: a no then fails with the code `denied`.

import { agent, tool, type, workflow } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const publish = tool({
  name: "publish",
  input: type({ tagline: "string" }),
  run: ({ tagline }) => `Published: ${tagline}`,
});
const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});

const launch = workflow({
  name: "launch",
  version: "1",
  input: type("string"),
  uses: [writer, publish],
  *run(flow, product) {
    const draft = yield* flow.child(writer, product);
    const approved = yield* flow.ask(
      "editor",
      { tagline: draft },
      { output: type("string") },
    );
    const published = yield* flow.call(publish, { tagline: approved });
    return { draft, approve: approved, publish: published };
  },
});

await using app = testRuntime({ replies: ["Boil water with sunshine."] });
const launched = await app.start(launch, "a solar kettle");
const gate = await launched.gate("editor");
console.log((await launched.settled()).waitingOn); // "answer"
console.log(gate.request); // {"tagline": "Boil water with sunshine."}

await gate.answer("Sunshine boils it.", { principal: "pat" });
console.log(await launched.output()); // {"draft": "Boil water with sunshine.", "approve": "Sunshine boils it.", "publish": "Published: Sunshine boils it."}
