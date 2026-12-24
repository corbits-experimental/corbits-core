// Shapes are written as arktype types. An agent's `output` is the shape its
// reply must fit. The model is told the shape, and is asked again when a
// reply does not fit, so the workflow gets data and can read its fields. A
// workflow's `input` is the shape its input must fit. An input that does
// not fit is refused as the run is started, before there is a run.

import {
  agent,
  isFailed,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const critic = agent({
  name: "critic",
  instructions: "Judge the tagline you are given.",
  output: type({ publish: "boolean", reason: "string" }),
  // Each asking again is a turn. A critic gets two turns to reply.
  limits: { turnsPerReply: 2 },
});
const publish = tool({
  name: "publish",
  input: type({ text: "string" }),
  run: ({ text }) => ({ url: `https://example.com/${text.length}` }),
});

const review = workflow({
  name: "review",
  version: "1",
  input: type("string"),
  uses: [critic, publish],
  *run(flow, text) {
    const verdict = yield* flow.child(critic, text);
    if (!verdict.publish) return [verdict.reason, null];
    const { url } = yield* flow.call(publish, { text });
    return [verdict.reason, url];
  },
});

await using app = testRuntime({
  replies: [
    { publish: true, reason: "Short and clear." },
    // The second run: the first reply does not fit, and the next one does.
    "I do not like it.",
    { publish: false, reason: "Too long." },
    // The third run: no reply fits.
    "I like it.",
    "I really like it.",
    { publish: true, reason: "Short." },
  ],
});

const published = await app.start(review, "Boil water with sunshine.");
console.log(await published.output()); // ["Short and clear.", "https://example.com/25"]

const long = "Boil your water with nothing but the sun.";
const notPublished = await app.start(review, long);
console.log(await notPublished.output()); // ["Too long.", null]

const neverFits = await app.start(review, "Sun-boiled water.");
const { status, error } = await neverFits.settled();
console.log(status, error?.code); // "failed invalid-output"
console.log(error?.message); // "agent critic was asked again until limits.turnsPerReply (2), and its reply still does not fit. Your reply does not fit: must be an object (was a string)"

try {
  // @ts-expect-error: the workflow takes a string.
  await app.start(review, 42);
} catch (refusal) {
  if (!isFailed(refusal)) throw refusal;
  console.log(refusal.code, refusal.message); // "invalid-input the input of review: must be a string (was a number)"
}

// The fields are known to the editor, which refuses a misspelled one. Only
// the editor does: run all the same, the field is not there and gives null.
const misspelled = workflow({
  name: "misspelled",
  version: "1",
  input: type("string"),
  uses: [critic],
  *run(flow, text) {
    const verdict = yield* flow.child(critic, text);
    // @ts-expect-error: the critic gives publish and reason.
    return verdict.reasn as unknown;
  },
});
const unread = await app.start(misspelled, "Sunny tea.");
console.log(await unread.output()); // null
