// A workflow can declare two kinds of shape, written as arktype types like
// a tool's `input`. `accepts` is the shape the workflow's input must fit,
// checked as the run starts. A step's `returns` is the shape its output
// must fit. An agent's reply is text, so it is parsed as JSON first, and
// what fits becomes the step's output. Later steps can read its fields, and
// each path they read is checked against the shape when the workflow is
// defined. So a misspelled field is refused before anything runs. A reply
// that does not parse or does not fit fails the step with code
// "invalid-output", and that failure goes through `retry` and `onFailure`
// like any other (04-workflow-failure). A tool's result is checked the same
// way, and so is a compute's (06-workflow-code/04-an-order).

import { defineTool, runLocal } from "@corbits-experimental/core-local";
import {
  defineAgent,
  defineWorkflow,
  firstOf,
  from,
  list,
  literal,
  object,
  run,
  tool,
} from "@corbits-experimental/core";
import { type } from "arktype";

const critic = defineAgent({
  id: "critic",
  systemPrompt:
    'Judge the tagline you are given. Reply with JSON: {"publish": true or false, "reason": "..."}.',
});
const publish = defineTool({
  name: "publish",
  input: type({ text: "string" }),
  handler: ({ text }) => ({ url: `https://example.com/${text.length}` }),
});

const defineReview = (verdictField: string) =>
  defineWorkflow({
    id: "review",
    accepts: type("string"),
    steps: {
      judge: run(critic, {
        returns: type({ publish: "boolean", reason: "string" }),
      }),
      post: tool("publish", {
        when: from("steps.judge.output.publish"),
        input: object({ text: from("input") }),
        returns: type({ url: "string" }),
      }),
    },
    // `list` builds a list from what each selector reads. The post step may
    // be skipped, so its url is read through `firstOf`, which gives null
    // when there is none.
    output: list([
      from(`steps.judge.output.${verdictField}`),
      firstOf(from("steps.post.output.url"), literal(null)),
    ]),
  });

const workflow = defineReview("reason");
const published = await runLocal(workflow, {
  input: "Boil water with sunshine.",
  script: ['{"publish": true, "reason": "Short and clear."}'],
  tools: [publish],
});
console.log(published.output); // ["Short and clear.", "https://example.com/25"]

const notPublished = await runLocal(workflow, {
  input: "Boil your water with nothing but the sun.",
  script: ['{"publish": false, "reason": "Too long."}'],
  tools: [publish],
});
console.log(notPublished.output); // ["Too long.", null]

const notJson = await runLocal(workflow, {
  input: "Sun-boiled water.",
  script: ["I like it."],
  tools: [publish],
});
console.log(notJson.error); // {"message": "step judge: its reply is not JSON: I like it.", "code": "invalid-output"}

const numberInput = await runLocal(workflow, { input: 42 });
console.log(numberInput.status, numberInput.error?.code); // "failed invalid-input"
console.log(numberInput.error?.message); // "workflow review: its input does not fit: must be a string (was a number)"

try {
  defineReview("reasn");
} catch (error) {
  console.log((error as Error).message); // "workflow review: its output: steps.judge.output.reasn cannot resolve: steps.judge.output declares no reasn; it is an object of publish, reason"
}
