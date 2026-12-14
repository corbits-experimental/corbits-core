// A person in the middle of a workflow. The `approve` step is a tool step
// whose tool answers `pending`, as in 02-people-in-the-loop/01-ask-a-person.
// So the workflow opens an answer gate for that step and waits. The
// person's answer becomes the step's output, and the steps after it go on
// from there.

import {
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import {
  defineAgent,
  defineWorkflow,
  run,
  tool,
} from "@corbits-experimental/core";
import { type } from "arktype";

const askEditor = defineTool({
  name: "ask_editor",
  input: type({ input: "string" }),
  handler: ({ input }) => ({ pending: { request: { tagline: input } } }),
});
const publish = defineTool({
  name: "publish",
  input: type({ input: "string" }),
  handler: ({ input }) => `Published: ${input}`,
});
const writer = defineAgent({
  id: "writer",
  systemPrompt: "Write a one-line tagline for the product you are given.",
});

const workflow = defineWorkflow({
  id: "launch",
  steps: {
    draft: run(writer),
    approve: tool("ask_editor", { after: ["draft"] }),
    publish: tool("publish", { after: ["approve"] }),
  },
});

await using runtime = createLocalRuntime({
  script: ["Boil water with sunshine."],
  tools: [askEditor, publish],
});
const waiting = await runtime.run(workflow, { input: "a solar kettle" });
const [gate] = waiting.gates;
console.log(waiting.waitingOn); // "answer"
console.log(gate?.request); // {"tagline": "Boil water with sunshine."}

await runtime.answer(gate, { content: "Sunshine boils it.", principal: "pat" });
const finished = await runtime.run(waiting.runId);
console.log(finished.output); // {"approve": "Sunshine boils it.", "draft": "Boil water with sunshine.", "publish": "Published: Sunshine boils it."}
