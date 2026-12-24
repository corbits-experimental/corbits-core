// Some tools need a person to answer them. A tool that gives `pending` does
// not answer the model yet. Instead the agent opens a gate: a point where
// the run waits for someone outside it. The gate carries the tool's
// `request`. `gate.answer` closes the gate, what it is given becomes the
// tool's result, and the model reads that result next. `principal` records
// who answered.

import { agent, pending, tool, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const askUser = tool({
  name: "ask_user",
  description: "Ask the user a question and wait for the answer.",
  input: type({ question: "string" }),
  run: ({ question }) => pending<string>({ question }),
});

const planner = agent({
  name: "planner",
  instructions: "Plan the team lunch. Ask the user what you do not know.",
  tools: [askUser],
});

await using app = testRuntime({
  replies: [
    askUser.calls({ question: "How many people?" }),
    "Booked a table for 6.",
  ],
});

const run = await app.start(planner, "Book lunch on Friday.");
const gate = await run.gate("ask_user");
const { waitingOn } = await run.settled();
console.log(waitingOn); // "answer"
console.log(gate.request); // {"question": "How many people?"}

await gate.answer("6", { principal: "pat" });
const { status, output } = await run.settled();
console.log(status, output); // "completed Booked a table for 6."
