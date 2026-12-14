// A spending limit that a person can raise. `before` reads what the run
// has spent. Past the limit, it asks a person before the model is asked
// again, and the run waits at an answer gate whose request says why. The
// answer calls `before` again, which records the raise and lets the
// request go on. The limit is kept in `config`, so changing it changes the
// agent's hash.

import { createLocalRuntime, say } from "@corbits-experimental/core-local";
import {
  defineModule,
  definePayload,
  totalUsage,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const budget = defineModule({
  name: "budget",
  events: { raised: type({ principal: "string", tokens: "number" }) },
});
const OverBudget = definePayload(
  "budget.exceeded",
  type({ spent: "number", limit: "number" }),
);

const agent = defineAgent({
  id: "researcher",
  systemPrompt: "Research what you are asked. Be brief.",
  conversation: "open",
  modules: [budget],
  config: { tokens: 100 },
  before: ({ state, answer, config }) => {
    if (answer?.content === "No.") {
      return { fail: { message: "budget not raised", code: "budget" } };
    }
    if (answer) {
      const raise = {
        principal: answer.principal ?? "",
        tokens: config.tokens,
      };
      return { record: [budget.events.raised.append(raise)] };
    }
    const usage = totalUsage(state);
    const spent = usage.input + usage.output;
    const limit = config.tokens * (1 + budget.read(state).raised.length);
    return spent >= limit
      ? { ask: OverBudget.make({ spent, limit }) }
      : undefined;
  },
});

await using runtime = createLocalRuntime({
  script: [
    say("Three sources found.", { usage: { input: 90, output: 30 } }),
    "The second agrees with the first.",
  ],
});
const { runId } = await runtime.run(agent, {
  input: "Find sources on tides.",
});
await runtime.send(runId, "Compare them.");

const waitingForRaise = await runtime.run(runId);
const [budgetGate] = waitingForRaise.gates;
console.log(waitingForRaise.waitingOn); // "answer"
console.log(OverBudget.read(budgetGate?.request)); // {"spent": 120, "limit": 100}

await runtime.answer(budgetGate, { content: "Yes, go on.", principal: "pat" });
const finished = await runtime.run(runId);
console.log(finished.reply); // "The second agrees with the first."
console.log(budget.read(finished.state).raised); // [{"principal": "pat", "tokens": 100}]
