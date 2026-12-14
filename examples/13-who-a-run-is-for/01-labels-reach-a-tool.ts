// A run records who started it and what it is for, as `principal` and
// `labels` on its `run.started` event. The node sets `principal`; a hub sets
// it to the caller it authenticated. The node copies both to every child
// run and passes them to every port call of the run. So a tool can limit
// what it does by them, without the model passing them along.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const whoAsked = defineTool({
  name: "who_asked",
  description: "Say whom this run is for.",
  handler: (_args, { context }) =>
    `${context.principal ?? "nobody"} for ${context.labels?.["team"] ?? "no team"}`,
});

const agent = defineAgent({
  id: "concierge",
  systemPrompt: "Find out whom you work for.",
  tools: [whoAsked],
});

const result = await runLocal(agent, {
  input: "Who is this for?",
  principal: "user:ana",
  labels: { team: "billing" },
  script: [callTool("who_asked"), "Done."],
});

// The node adds `run.root`, the run's own id, which its children inherit.
const { "run.root": root, ...given } = result.state.status.labels ?? {};
console.log(given); // {"team": "billing"}
console.log(root === result.runId); // true
console.log(toolResults(result.state).map((toolResult) => toolResult.text)); // ["user:ana for billing"]
console.log(result.output); // "Done."
