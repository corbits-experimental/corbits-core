// `defineTool` makes a tool: a name, a description, the shape of its
// `input`, and a handler that runs when the model calls it. The agent
// offers the tool to the model and also carries its handler, so the run
// needs nothing else. In the script, `callTool` is a reply that calls the
// tool. The model then sees what the handler returned and answers from it.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const weather = defineTool({
  name: "weather",
  description: "Today's weather in a city.",
  input: type({ city: "string" }),
  handler: ({ city }) => `Rain in ${city}.`,
});

const agent = defineAgent({
  id: "forecaster",
  systemPrompt: "Answer questions about the weather with the weather tool.",
  tools: [weather],
});

const result = await runLocal(agent, {
  input: "Do I need an umbrella in Lisbon?",
  script: [callTool("weather", { city: "Lisbon" }), "Yes: rain."],
});

console.log(toolResults(result.state)[0]?.text); // "Rain in Lisbon."
console.log(result.output); // "Yes: rain."
