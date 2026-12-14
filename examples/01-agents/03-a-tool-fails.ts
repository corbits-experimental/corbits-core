// A tool whose handler throws does not fail the run. The error message
// becomes the result of that call, marked `isError`, and the model decides
// what to do next. Here the live rate fails, so the model asks for
// yesterday's rate instead.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const liveRate = defineTool({
  name: "live_rate",
  description: "The EUR to USD rate now.",
  handler: () => {
    throw new Error("rates service is down");
  },
});
const cachedRate = defineTool({
  name: "cached_rate",
  description: "Yesterday's EUR to USD rate.",
  handler: () => "1.08",
});

const agent = defineAgent({
  id: "converter",
  systemPrompt: "Convert euros to dollars. Prefer the live rate.",
  tools: [liveRate, cachedRate],
});

const result = await runLocal(agent, {
  input: "What is 100 EUR in USD?",
  script: [
    callTool("live_rate"),
    callTool("cached_rate"),
    "About 108 USD, at yesterday's rate.",
  ],
});

const [liveRateResult, cachedRateResult] = toolResults(result.state);
console.log(liveRateResult?.isError, liveRateResult?.text); // "true rates service is down"
console.log(cachedRateResult?.isError, cachedRateResult?.text); // "false 1.08"
console.log(result.output); // "About 108 USD, at yesterday's rate."
