// The tool decides what the person sees, because the gate's `request` is
// whatever the tool puts in it. Here that is the choices and the kind of
// file the person may attach. The answer can also be more than text: here
// it is a text block and an image block, and `content` says that they are
// blocks for the model to see and not data. `bytes` hands the image
// to the run, which keeps it in its blobs and names it in the log. The
// call's result keeps both blocks, so the model sees the image itself and
// not a description of it.

import {
  agent,
  bytes,
  content,
  imageBlock,
  pending,
  tool,
  toolResults,
  type,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const chooseColor = tool({
  name: "choose",
  description: "Ask the user to pick one option; they may attach a file.",
  input: type({ options: "string[] >= 2" }),
  run: ({ options }) => pending({ choices: options, attach: "image/png" }),
});

const designer = agent({
  name: "designer",
  instructions: "Pick a logo color with the user, then describe the logo.",
  tools: [chooseColor],
});

await using app = testRuntime({
  replies: [
    chooseColor.calls({ options: ["red", "blue"] }),
    "A blue circle, as in your sketch.",
  ],
});

const run = await app.start(designer, "Make me a logo.");
const gate = await run.gate("choose");
console.log(gate.request); // {"choices": ["red", "blue"], "attach": "image/png"}

const sketch = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
);
await gate.answer(
  content([
    { type: "text", text: "blue" },
    imageBlock(bytes(sketch, "image/png")),
  ]),
);
await run.output();

const [result] = toolResults(await run.state());
console.log(result?.content.map((block) => block.type)); // ["text", "image"]
