// What the model reads of what arrives. By default a message reaches the
// model with who it is from, its subject and its attachments. For anything
// else, such as a module's input, the agent's `show` says how it reaches
// the model. And an op tool's `result` says how its output reads, in place
// of JSON.

import {
  agent,
  asTool,
  defineModule,
  textOf,
  toolResults,
  type,
} from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

const tickets = defineModule({
  name: "tickets",
  ops: {
    open: {
      input: type({ title: "string" }),
      output: type({ ticketId: "string" }),
    },
  },
  inputs: { closed: type({ ticketId: "string" }) },
});

const helpdesk = agent({
  name: "helpdesk",
  instructions: "File a ticket for each problem you are told of.",
  conversation: true,
  tools: [
    asTool(tickets.ops.open, {
      description: "Open a ticket.",
      result: ({ ticketId }) => `Ticket ${ticketId} is open.`,
    }),
  ],
  show: ({ cause }) => {
    const closed = tickets.inputs.closed.read(cause);
    return (
      closed &&
      `${closed.principal ?? "Someone"} closed ${closed.data.ticketId}.`
    );
  },
});

await using app = testRuntime({
  adapters: {
    tickets: tickets.adapter({
      open: () => ({ ok: true, output: { ticketId: "T-7" } }),
    }),
  },
  replies: [
    "Hello.",
    calls("open", { title: "Printer jams" }),
    "Filed as T-7.",
    "Glad it works.",
  ],
});
const chat = app.chat(helpdesk);
await chat.send("Hi.");
await chat.send({
  from: "ada@example.com",
  subject: "Printer",
  content: "It jams.",
});
// What is not a message is pushed to the run, and the agent answers it too.
await chat.run.push(
  tickets.inputs.closed({ ticketId: "T-7" }, { id: "T-7", principal: "sam" }),
);
await chat.run.settled();

// Tool results are user turns too, so they are left out here.
const state = await chat.run.state();
const userTurns = state.conversation.filter(
  ({ turn }) => turn.role === "user" && turn.content[0]?.type === "text",
);
console.log(userTurns.map(({ turn }) => textOf(turn))); // ["Hi.", "From: ada@example.com\nSubject: Printer\n\nIt jams.", "sam closed T-7."]
console.log(toolResults(state).map((toolResult) => toolResult.text)); // ["Ticket T-7 is open."]
