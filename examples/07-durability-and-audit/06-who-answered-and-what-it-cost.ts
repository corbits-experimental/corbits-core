// The log is also the audit trail. A person's answer is an input event,
// and its `principal` says who gave it. Each reply of the model leaves a
// `usage.recorded` event that names the source that answered. Here both
// are read from the events alone, as an auditor with nothing but the log
// would read them.

import { agent, pending, tool, totalUsage } from "@corbits-experimental/core";
import { says, testRuntime } from "@corbits-experimental/core/testing";
import { answers, runState } from "@corbits-experimental/core-protocol";

const askBudget = tool({
  name: "ask_budget",
  description: "Ask the finance team for a budget.",
  run: () => pending<string>("What is the offsite budget?"),
});
const planner = agent({
  name: "planner",
  instructions: "Plan the offsite. Ask finance for the budget.",
  tools: [askBudget],
  model: { sourceId: "default", model: "small" },
});

await using app = testRuntime({
  // `says` tells what a reply cost. The tool call costs the default, 10 in
  // and 5 out.
  replies: [
    askBudget.calls(),
    says("Book the lake house.", { usage: { input: 400, output: 60 } }),
  ],
});
const run = await app.start(planner, "Plan our offsite.");
const budgetGate = await run.gate("ask_budget");
await budgetGate.answer("5000 EUR", { principal: "pat" });
await run.output();

const events = await run.log();
const whoAnswered = answers(events).map(({ gate, answer }) => [
  gate.request,
  answer.principal,
  answer.content,
]);
console.log(whoAnswered); // [["What is the offsite budget?", "pat", "5000 EUR"]]

const state = runState.fold(events);
console.log(state.usage.bySource.map((row) => [row.sourceId, row.model])); // [["default", "small"]]
console.log(totalUsage(state)); // {"input": 410, "output": 65, "cacheRead": 0, "cacheWrite": 0, "thinking": 0}
