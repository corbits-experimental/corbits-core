// Some tools need a person to answer them. A handler that returns `pending`
// does not answer the model yet. Instead the agent opens a gate: a point
// where the run waits for someone outside it. The gate carries the
// handler's `request`. `answer` closes the gate, its `content` becomes the
// tool's result, and the model reads that result next. `principal` records
// who answered.

import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const askUser = defineTool({
  name: "ask_user",
  description: "Ask the user a question and wait for the answer.",
  input: type({ question: "string" }),
  handler: ({ question }) => ({ pending: { request: { question } } }),
});

const agent = defineAgent({
  id: "planner",
  systemPrompt: "Plan the team lunch. Ask the user what you do not know.",
  tools: [askUser],
});

await using runtime = createLocalRuntime({
  script: [
    callTool("ask_user", { question: "How many people?" }),
    "Booked a table for 6.",
  ],
});

const waiting = await runtime.run(agent, { input: "Book lunch on Friday." });
const [gate] = waiting.gates;
console.log(waiting.waitingOn); // "answer"
console.log(gate?.request); // {"question": "How many people?"}

await runtime.answer(gate, { content: "6", principal: "pat" });
const finished = await runtime.run(waiting.runId);
console.log(finished.status, finished.output); // "completed Booked a table for 6."
