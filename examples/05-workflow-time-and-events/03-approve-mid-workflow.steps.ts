// A person in the middle of a workflow of steps. No step of a plan asks a
// person by itself. A tool does: it gives `pending`, as in
// 02-people-in-the-loop/01-ask-a-person. So the step waits at a gate, the
// person's answer becomes what the step gives, and the steps that read it
// go on from there.

import { agent, pending, tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const askEditor = tool({
  name: "ask_editor",
  input: type({ tagline: "string" }),
  run: ({ tagline }) => pending<string>({ tagline }),
});
const publish = tool({
  name: "publish",
  input: type({ tagline: "string" }),
  run: ({ tagline }) => `Published: ${tagline}`,
});
const writer = agent({
  name: "writer",
  instructions: "Write a one-line tagline for the product you are given.",
});

const launch = plan({ name: "launch", input: type("string") }, (p) => {
  const draft = p.run("draft", writer, p.input);
  const approve = p.call("approve", askEditor, { tagline: draft });
  return {
    draft,
    approve,
    publish: p.call("publish", publish, { tagline: approve }),
  };
});

await using app = testRuntime({ replies: ["Boil water with sunshine."] });
const launched = await app.start(launch, "a solar kettle");
const gate = await launched.gate("approve");
console.log((await launched.settled()).waitingOn); // "answer"
console.log(gate.request); // {"tagline": "Boil water with sunshine."}

await gate.answer("Sunshine boils it.", { principal: "pat" });
console.log(await launched.output()); // {"approve": "Sunshine boils it.", "draft": "Boil water with sunshine.", "publish": "Published: Sunshine boils it."}
