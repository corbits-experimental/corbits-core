// `flow.child` takes a workflow as readily as an agent, so a workflow can
// run another. Here a gate opens two levels down, in the agent that the
// inner workflow runs. The outer run's own state holds no gate. But a run's
// `gates()`, and `gate()` and `settled()` with it, look through the whole
// tree of runs below it, so whoever started the outer run finds the
// question and answers it.

import {
  agent,
  pending,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const askPrice = tool({
  name: "ask_price",
  description: "Ask a person what to charge.",
  run: () => pending<string>("What should the kettle cost?"),
});
const pricer = agent({
  name: "pricer",
  instructions: "Price the product you are given. Ask a person.",
  tools: [askPrice],
});
const pricing = workflow({
  name: "pricing",
  version: "1",
  input: type("string"),
  uses: [pricer],
  *run(flow, product) {
    return { price: yield* flow.child(pricer, product) };
  },
});
const launch = workflow({
  name: "launch",
  version: "1",
  input: type("string"),
  uses: [pricing],
  *run(flow, product) {
    return { pricing: yield* flow.child(pricing, product) };
  },
});

await using app = testRuntime({
  replies: [askPrice.calls(), "It sells for 49 EUR."],
});
const launched = await app.start(launch, "a solar kettle");
const gate = await launched.gate();
console.log((await launched.state()).gates.length); // 0
console.log([gate.from, gate.request]); // ["pricer", "What should the kettle cost?"]

await gate.answer("49 EUR");
console.log(await launched.output()); // {"pricing": {"price": "It sells for 49 EUR."}}
