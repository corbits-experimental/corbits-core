// `p.run` takes a workflow as readily as an agent, whether it is a plan or
// a function, so a workflow can be a step of another. Here a gate opens two
// levels down, in the agent that the inner plan runs. The outer run's own
// state holds no gate, but its `gate()` looks through the whole tree of
// runs below it, so the question is found and answered there.

import { agent, pending, tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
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
const pricing = plan({ name: "pricing", input: type("string") }, (p) => ({
  price: p.run("price", pricer, p.input),
}));
const launch = plan({ name: "launch", input: type("string") }, (p) => ({
  pricing: p.run("pricing", pricing, p.input),
}));

await using app = testRuntime({
  replies: [askPrice.calls(), "It sells for 49 EUR."],
});
const launched = await app.start(launch, "a solar kettle");
const gate = await launched.gate();
console.log((await launched.state()).gates.length); // 0
console.log([gate.from, gate.request]); // ["pricer", "What should the kettle cost?"]

await gate.answer("49 EUR");
console.log(await launched.output()); // {"pricing": {"price": "It sells for 49 EUR."}}
