// A spending limit that a person can raise. `before` reads what the run
// has spent. Past the limit, it asks a person before the model is asked
// again, and the run waits at an answer gate whose request says why. The
// answer calls `before` again, which records the raise and lets the
// request go on. The limit is kept in `config`, so changing it changes the
// agent's hash.

import {
  agent,
  defineModule,
  totalUsage,
  type,
} from "@corbits-experimental/core";
import { says, testRuntime } from "@corbits-experimental/core/testing";
import { definePayload } from "@corbits-experimental/core-protocol";

const budget = defineModule({
  name: "budget",
  events: { raised: type({ principal: "string", tokens: "number" }) },
});
const OverBudget = definePayload(
  "budget.exceeded",
  type({ spent: "number", limit: "number" }),
);

const researcher = agent({
  name: "researcher",
  instructions: "Research what you are asked. Be brief.",
  conversation: true,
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

await using app = testRuntime({
  replies: [
    says("Three sources found.", { usage: { input: 90, output: 30 } }),
    "The second agrees with the first.",
  ],
});
const chat = app.chat(researcher, {
  onGate: async (gate) => {
    console.log(gate.type); // "answer"
    console.log(OverBudget.read(gate.request)); // {"spent": 120, "limit": 100}
    await gate.answer("Yes, go on.", { principal: "pat" });
  },
});
await chat.send("Find sources on tides.");
console.log(await chat.send("Compare them.")); // "The second agrees with the first."
console.log(budget.read(await chat.run.state()).raised); // [{"principal": "pat", "tokens": 100}]
