// A model that never stops calling its tool. `limits.turnsPerReply` limits
// how many turns an agent takes from the model for one answer: a message
// that comes once a reply has stood starts the count again, so an open
// conversation is bounded per task, not over its life. Past the limit the
// run fails and names the agent and the limit, instead of spending tokens
// forever. `settled` says how a run ended without throwing.

import { agent, tool } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const buildStatus = tool({
  name: "build_status",
  description: "The build's status now.",
  run: () => "running",
});

const poller = agent({
  name: "poller",
  instructions: "Wait until the build is green, then say so.",
  tools: [buildStatus],
  limits: { turnsPerReply: 3 },
});

// Every time it is asked, the model calls the tool again.
await using app = testRuntime({ replies: () => buildStatus.calls() });
const run = await app.start(poller, "Tell me when the build is green.");
const { status, error } = await run.settled();

console.log(status); // "failed"
console.log(error?.code, error?.message); // "max-turns agent poller took 3 turns for one reply and was not done"
