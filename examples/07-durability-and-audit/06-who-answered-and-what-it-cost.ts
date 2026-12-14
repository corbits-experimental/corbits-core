// The log is also the audit trail. A person's answer is an input event,
// and its `principal` says who gave it. Each reply of the model leaves a
// `usage.recorded` event that names the source that answered. Here both
// are read from the events alone, as an auditor with nothing but the log
// would read them.

import {
  callTool,
  createLocalRuntime,
  defineTool,
  say,
} from "@corbits-experimental/core-local";
import {
  answers,
  runState,
  totalUsage,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const askBudget = defineTool({
  name: "ask_budget",
  description: "Ask the finance team for a budget.",
  handler: () => ({ pending: { request: "What is the offsite budget?" } }),
});
const agent = defineAgent({
  id: "planner",
  systemPrompt: "Plan the offsite. Ask finance for the budget.",
  tools: [askBudget],
  source: { sourceId: "default", model: "small" },
});

await using runtime = createLocalRuntime({
  // A scripted reply can say what it cost. The tool call costs the
  // default, 10 in and 5 out.
  script: [
    callTool("ask_budget"),
    say("Book the lake house.", { usage: { input: 400, output: 60 } }),
  ],
});
const {
  runId,
  gates: [budgetGate],
} = await runtime.run(agent, { input: "Plan our offsite." });
await runtime.answer(budgetGate, { content: "5000 EUR", principal: "pat" });
await runtime.run(runId);

const events = await runtime.events(runId);
const whoAnswered = answers(events).map(({ gate, answer }) => [
  gate.request,
  answer.principal,
  answer.content,
]);
console.log(whoAnswered); // [["What is the offsite budget?", "pat", "5000 EUR"]]

const state = runState.fold(events);
console.log(state.usage.bySource.map((row) => [row.sourceId, row.model])); // [["default", "small"]]
console.log(totalUsage(state)); // {"input": 410, "output": 65, "cacheRead": 0, "cacheWrite": 0, "thinking": 0}
