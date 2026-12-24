// A run records who started it and what it is for, as `principal` and
// `labels` on its `run.started` event. The node sets `principal`; a hub sets
// it to the caller it authenticated. The node copies both to every child
// run and passes them to every port call of the run. So a tool can limit
// what it does by them, without the model passing them along.

import { agent, tool, toolResults } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const whoAsked = tool({
  name: "who_asked",
  description: "Say whom this run is for.",
  run: (_input, { context }) =>
    `${context.principal ?? "nobody"} for ${context.labels?.["team"] ?? "no team"}`,
});

const concierge = agent({
  name: "concierge",
  instructions: "Find out whom you work for.",
  tools: [whoAsked],
});

await using app = testRuntime({ replies: [whoAsked.calls(), "Done."] });
const run = await app.start(concierge, "Who is this for?", {
  principal: "user:ana",
  labels: { team: "billing" },
});
const output = await run.output();
const state = await run.state();

// The node adds `run.root`, the run's own id, which its children inherit.
const { "run.root": root, ...given } = state.status.labels ?? {};
console.log(given); // {"team": "billing"}
console.log(root === run.id); // true
console.log(toolResults(state).map((toolResult) => toolResult.text)); // ["user:ana for billing"]
console.log(output); // "Done."
