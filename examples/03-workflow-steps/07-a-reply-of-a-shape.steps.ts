// In a plan, a step can have an `output` too: the shape of what it must
// give. An agent's reply is text, so it is parsed as JSON first, and what
// fits becomes the step's output. Later steps can read its fields, and each
// path they read is checked against the shape while the plan is written. So
// a misspelled field is refused before anything runs. A reply that does not
// parse or does not fit is not asked for again: it fails the step with the
// code "invalid-output". An agent with an `output` of its own is asked
// again, and works in a plan as well.

import { agent, isFailed, tool, type } from "@corbits-experimental/core";
import { or, plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const critic = agent({
  name: "critic",
  instructions:
    'Judge the tagline you are given. Reply with JSON: {"publish": true or false, "reason": "..."}.',
});
const Verdict = type({ publish: "boolean", reason: "string" });
const publish = tool({
  name: "publish",
  input: type({ text: "string" }),
  run: ({ text }) => ({ url: `https://example.com/${text.length}` }),
});

const review = plan({ name: "review", input: type("string") }, (p) => {
  const judge = p.run("judge", critic, p.input, { output: Verdict });
  const post = p.call(
    "post",
    publish,
    { text: p.input },
    { when: judge.publish },
  );
  // The post step may be skipped, so its url is read with `or`, which gives
  // null when there is none.
  return [judge.reason, or(post.url, null)];
});

await using app = testRuntime({
  replies: [
    { publish: true, reason: "Short and clear." },
    { publish: false, reason: "Too long." },
    "I like it.",
  ],
});

const published = await app.start(review, "Boil water with sunshine.");
console.log(await published.output()); // ["Short and clear.", "https://example.com/25"]

const long = "Boil your water with nothing but the sun.";
const notPublished = await app.start(review, long);
console.log(await notPublished.output()); // ["Too long.", null]

const notJson = await app.start(review, "Sun-boiled water.");
const { error } = await notJson.settled();
console.log(error?.code, error?.message); // "invalid-output step judge: its reply is not JSON: I like it."

try {
  // @ts-expect-error: the plan takes a string.
  await app.start(review, 42);
} catch (refusal) {
  if (!isFailed(refusal)) throw refusal;
  console.log(refusal.code, refusal.message); // "invalid-input the input of review: must be a string (was a number)"
}

try {
  plan({ name: "review", input: type("string") }, (p) => {
    const judge = p.run("judge", critic, p.input, { output: Verdict });
    // @ts-expect-error: a verdict has publish and reason.
    return judge.reasn as unknown;
  });
} catch (refusal) {
  console.log((refusal as Error).message); // "workflow review: its output: steps.judge.output.reasn cannot resolve: steps.judge.output declares no reasn; it is an object of publish, reason"
}
