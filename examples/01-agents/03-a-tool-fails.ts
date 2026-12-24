// A tool that throws does not fail the run. The error message becomes the
// result of that call, marked `isError`, and the model decides what to do
// next. Here the live rate fails, so the model asks for yesterday's rate
// instead. `toolResults` reads from the run's state what the model was told.

import { agent, tool, toolResults } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const liveRate = tool({
  name: "live_rate",
  description: "The EUR to USD rate now.",
  run: () => {
    throw new Error("rates service is down");
  },
});
const cachedRate = tool({
  name: "cached_rate",
  description: "Yesterday's EUR to USD rate.",
  run: () => "1.08",
});

const converter = agent({
  name: "converter",
  instructions: "Convert euros to dollars. Prefer the live rate.",
  tools: [liveRate, cachedRate],
});

await using app = testRuntime({
  replies: [
    liveRate.calls(),
    cachedRate.calls(),
    "About 108 USD, at yesterday's rate.",
  ],
});
const run = await app.start(converter, "What is 100 EUR in USD?");
const answer = await run.output();

const [live, cached] = toolResults(await run.state());
console.log(live?.isError, live?.text); // "true rates service is down"
console.log(cached?.isError, cached?.text); // "false 1.08"
console.log(answer); // "About 108 USD, at yesterday's rate."
