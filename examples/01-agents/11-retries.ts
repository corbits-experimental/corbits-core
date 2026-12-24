// A model that fails twice and then answers. A failure marked `retryable`
// does not fail the run. The agent sets a timer, waits `backoffMs`, and asks
// the model again. The wait doubles after each failure, and the agent tries
// `retry.attempts` times in all. When one of the `replies` is a `Failed`,
// the scripted model fails with it. In a `testRuntime` the waits pass at
// once.

import { agent, Failed } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const answerer = agent({
  name: "answerer",
  instructions: "Answer in one word.",
  // The default is 3 tries, 1 s apart.
  retry: { attempts: 3, backoffMs: 2000 },
});

const overloaded = new Failed({
  message: "overloaded",
  code: "rate-limited",
  retryable: true,
});
await using app = testRuntime({
  replies: [overloaded, overloaded, "Lisbon."],
});
const run = await app.start(answerer, "Capital of Portugal?");

console.log(await run.output()); // "Lisbon."
const { timers } = await run.state();
console.log(timers.map((timer) => timer.fired)); // [true, true]
