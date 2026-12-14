// The tool decides what the person sees, because the gate's `request` is
// whatever the handler puts in it. Here that is the choices and the kind of
// file the person may attach. The answer can also be more than text: its
// `content` here is a text block and an image block. `bytes` hands the
// image to the run, which keeps it in its blobs and names it in the log.
// The call's result keeps both blocks, so the model sees the image itself
// and not a description of it.

import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import {
  bytes,
  imageBlock,
  toolResults,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const chooseColor = defineTool({
  name: "choose",
  description: "Ask the user to pick one option; they may attach a file.",
  input: type({ options: "string[] >= 2" }),
  handler: ({ options }) => ({
    pending: { request: { choices: options, attach: "image/png" } },
  }),
});

const agent = defineAgent({
  id: "designer",
  systemPrompt: "Pick a logo color with the user, then describe the logo.",
  tools: [chooseColor],
});

await using runtime = createLocalRuntime({
  script: [
    callTool("choose", { options: ["red", "blue"] }),
    "A blue circle, as in your sketch.",
  ],
});

const {
  runId,
  gates: [gate],
} = await runtime.run(agent, { input: "Make me a logo." });
console.log(gate?.request); // {"choices": ["red", "blue"], "attach": "image/png"}

const sketch = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
);
await runtime.answer(gate, {
  content: [
    { type: "text", text: "blue" },
    imageBlock(bytes(sketch, "image/png")),
  ],
});
const { state } = await runtime.run(runId);

console.log(toolResults(state)[0]?.content.map((block) => block.type)); // ["text", "image"]
