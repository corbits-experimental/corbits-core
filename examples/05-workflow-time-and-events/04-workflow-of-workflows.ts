// `run` takes a workflow as readily as an agent, so a workflow can be a
// step of another. Here a gate opens two levels down, in the agent that the
// inner workflow runs. The outer run's own state holds no gate. But the
// `gates` that `runtime.run` returns list every gate in the tree of runs
// below it, as `runtime.gates({ runId })` does, so the caller can still
// find the gate and answer it.

import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineAgent, defineWorkflow, run } from "@corbits-experimental/core";

const askPrice = defineTool({
  name: "ask_price",
  description: "Ask a person what to charge.",
  handler: () => ({ pending: { request: "What should the kettle cost?" } }),
});
const pricer = defineAgent({
  id: "pricer",
  systemPrompt: "Price the product you are given. Ask a person.",
  tools: [askPrice],
});
const pricing = defineWorkflow({
  id: "pricing",
  steps: { price: run(pricer) },
});
const launch = defineWorkflow({
  id: "launch",
  steps: { pricing: run(pricing) },
});

await using runtime = createLocalRuntime({
  script: [callTool("ask_price"), "It sells for 49 EUR."],
});
const waiting = await runtime.run(launch, { input: "a solar kettle" });
console.log(waiting.state.gates.length); // 0

const [priceGate] = waiting.gates;
console.log([priceGate?.directorRef, priceGate?.request]); // ["pricer", "What should the kettle cost?"]
await runtime.answer(priceGate, { content: "49 EUR" });
const finished = await runtime.run(waiting.runId);
console.log(finished.output); // {"pricing": {"price": "It sells for 49 EUR."}}
