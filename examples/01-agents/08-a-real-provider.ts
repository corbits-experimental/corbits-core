// The agent of 01-hello on a real model. An agent's `model` is the model
// that answers it, and its key is read from the environment. So `run` needs
// no `inference` here. It uses Anthropic when ANTHROPIC_API_KEY is set, else
// OpenAI when OPENAI_API_KEY is. With neither key it says so and stops, so
// the example still runs anywhere.

import { agent, anthropic, openai, run } from "@corbits-experimental/core";

const model = process.env["ANTHROPIC_API_KEY"]
  ? anthropic("claude-sonnet-5-5")
  : process.env["OPENAI_API_KEY"]
    ? openai("gpt-5.6-sol")
    : undefined;

if (model === undefined) {
  console.log("Set ANTHROPIC_API_KEY or OPENAI_API_KEY to run this example."); // "Set ANTHROPIC_API_KEY or OPENAI_API_KEY to run this example."
  process.exit(0);
}

const greeter = agent({
  name: "greeter",
  model,
  instructions: "Greet the user in one short sentence.",
});

// The reply is different every time, so it goes to `console.info`, which
// the example test does not check. A key the provider refuses fails the
// run, and then `run` throws a `Failed` that says why.
console.info(await run(greeter, "Hi, I'm Ada."));
