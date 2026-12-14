// The agent of 01-hello on a real model. The inference port is the one a
// run asks for model replies, and an adapter is the code that fills a
// port. So instead of a `script`, this passes a provider's adapter as
// `ports.inference`. It uses Anthropic when ANTHROPIC_API_KEY is set, else
// OpenAI when OPENAI_API_KEY is. With neither key it says so and stops, so
// the example still runs anywhere.

import { createInferenceAnthropic } from "@corbits-experimental/core-adapter-inference-anthropic";
import { createInferenceOpenai } from "@corbits-experimental/core-adapter-inference-openai";
import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const anthropicKey = process.env["ANTHROPIC_API_KEY"];
const openaiKey = process.env["OPENAI_API_KEY"];
const inference = anthropicKey
  ? createInferenceAnthropic({ apiKey: anthropicKey })
  : openaiKey
    ? createInferenceOpenai({ apiKey: openaiKey })
    : undefined;

if (inference === undefined) {
  console.log("Set ANTHROPIC_API_KEY or OPENAI_API_KEY to run this example."); // "Set ANTHROPIC_API_KEY or OPENAI_API_KEY to run this example."
  process.exit(0);
}

const agent = defineAgent({
  id: "greeter",
  systemPrompt: "Greet the user in one short sentence.",
});

const result = await runLocal(agent, {
  input: "Hi, I'm Ada.",
  ports: { inference },
});

// The reply is different every time, so it goes to `console.info`, which
// the example test does not check. A key the provider refuses fails the run,
// and then `error` says why.
console.info(result.status, result.output ?? result.error);
