// A model that fails twice and then answers. A failure marked `retryable`
// does not fail the run. The agent sets a timer, waits `backoffMs`, and asks
// the model again. The wait doubles after each failure, and the agent tries
// `retry.attempts` times in all. When a script entry is a failure instead of
// a reply, the scripted model fails with it.

import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "answerer",
  systemPrompt: "Answer in one word.",
  // Short waits keep the example quick. The default is 3 tries, 1 s apart.
  retry: { attempts: 3, backoffMs: 10 },
});

const overloadedFailure = {
  message: "overloaded",
  code: "rate-limited",
  retryable: true,
};
const result = await runLocal(agent, {
  input: "Capital of Portugal?",
  script: [overloadedFailure, overloadedFailure, "Lisbon."],
});

console.log(result.output); // "Lisbon."
console.log(result.state.timers.map((timer) => timer.fired)); // [true, true]
