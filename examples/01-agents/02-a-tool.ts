// `tool` makes a tool: a name, a description, the shape of its `input`, and
// `run`, which is called when the model calls the tool. The agent lists the
// tool, offers it to the model and carries its code. In a test, the `replies`
// of a `testRuntime` stand in for the model, and `weather.calls` is a reply
// that calls the tool. The model then sees what the tool gave and answers
// from it. `start` gives a handle to the run: `output` is the agent's
// answer, and `calls` is what a tool was asked and what it gave.

import { agent, tool, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const weather = tool({
  name: "weather",
  description: "Today's weather in a city.",
  input: type({ city: "string" }),
  run: ({ city }) => `Rain in ${city}.`,
});

const forecaster = agent({
  name: "forecaster",
  instructions: "Answer questions about the weather with the weather tool.",
  tools: [weather],
});

await using app = testRuntime({
  replies: [weather.calls({ city: "Lisbon" }), "Yes: rain."],
});
const run = await app.start(forecaster, "Do I need an umbrella in Lisbon?");
const answer = await run.output();

const [call] = await run.calls(weather);
console.log(call?.output); // "Rain in Lisbon."
console.log(answer); // "Yes: rain."
